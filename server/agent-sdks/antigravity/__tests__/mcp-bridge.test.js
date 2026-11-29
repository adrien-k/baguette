import { describe, it, expect, afterEach } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_AWAIT_TIMEOUT_MS } from '../../../../shared/mcp-await-timeout.js';
import { startAcpMcpBridge } from '../../acp/mcp-bridge.ts';
import {
  ACP_MAX_TOOL_JSON_BYTES,
  ACP_MAX_TOOL_LIST_JSON_BYTES,
  acpToolJsonByteLength,
} from '../../acp/mcp-tool-listing.ts';
import { buildBaseAgentTools } from '../../../services/mcp/registries/base_agent.js';
import { buildBuilderAgentTools } from '../../../services/mcp/registries/builder_agent.js';

const DROPPED_BY_ANTIGRAVITY_BEFORE_FIT = [
  'StartSubagent',
  'CreateSession',
  'RunTask',
  'GitPush',
  'PrWorkflows',
  'PrWorkflowLogs',
  'ConfigureMcpServer',
];

function stubApp() {
  return {
    get() {
      return () => ({
        where() {
          return this;
        },
        first() {
          return null;
        },
      });
    },
    service() {
      return {};
    },
  };
}

function builderToolDescriptors(mode) {
  const app = stubApp();
  const user = { id: 1, subagent_default_mode: mode };
  const session = {
    id: 1,
    user_id: 1,
    session_path: '/tmp',
    repo_full_name: 'example/repo',
    local_branch: 'main',
    remote_branch: 'main',
  };
  const agent = { id: 1, agent_type: 'builder' };
  return [
    ...buildBaseAgentTools(user, app, { callerSession: session, callerAgent: agent }),
    ...buildBuilderAgentTools(session, app, { agent }),
  ].map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    schema: tool.schema,
    handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  }));
}

describe('startAcpMcpBridge', () => {
  let bridge = null;
  let client = null;

  afterEach(async () => {
    if (client) {
      await client.close().catch(() => {});
      client = null;
    }
    if (bridge) {
      await bridge.close().catch(() => {});
      bridge = null;
    }
  });

  it('requires bearer authentication and returns 404 on unknown paths', async () => {
    bridge = await startAcpMcpBridge([]);

    const unauth = await fetch(bridge.url, { method: 'POST', body: '{}' });
    expect(unauth.status).toBe(401);

    const wrongToken = await fetch(bridge.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong' },
      body: '{}',
    });
    expect(wrongToken.status).toBe(401);

    const badPath = await fetch(bridge.url.replace('/mcp', '/other'), {
      method: 'GET',
      headers: { Authorization: `Bearer ${bridge.token}` },
    });
    expect(badPath.status).toBe(404);
  });

  it('serves registered Baguette tools over Streamable HTTP and captures FIFO results', async () => {
    bridge = await startAcpMcpBridge([
      {
        name: 'CreateTodo',
        description: 'Create a todo item',
        schema: { title: z.string() },
        handler: async ({ title }) => ({
          content: [{ type: 'text', text: JSON.stringify({ created: title }) }],
        }),
      },
      {
        name: 'FailingTool',
        description: 'Fails explicitly',
        schema: {},
        handler: async () => ({
          isError: true,
          content: [{ type: 'text', text: 'boom' }],
        }),
      },
    ]);

    expect(bridge.acpServerConfig).toEqual({
      type: 'http',
      name: 'baguette',
      url: bridge.url,
      headers: [{ name: 'Authorization', value: `Bearer ${bridge.token}` }],
      timeoutSeconds: Math.ceil(MCP_AWAIT_TIMEOUT_MS / 1000),
    });

    client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(bridge.url), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bridge.token}`,
        },
      },
    });
    await client.connect(transport);

    const listRes = await client.listTools();
    expect(listRes.tools.map((t) => t.name)).toEqual(['CreateTodo', 'FailingTool']);

    await client.callTool({ name: 'CreateTodo', arguments: { title: 'first' } });
    await client.callTool({ name: 'CreateTodo', arguments: { title: 'second' } });
    await client.callTool({ name: 'FailingTool', arguments: {} });

    expect(bridge.consumeToolResult('CreateTodo')).toEqual({
      raw: [{ type: 'text', text: JSON.stringify({ created: 'first' }) }],
      isError: false,
    });
    expect(bridge.consumeToolResult('CreateTodo')).toEqual({
      raw: [{ type: 'text', text: JSON.stringify({ created: 'second' }) }],
      isError: false,
    });
    expect(bridge.consumeToolResult('CreateTodo')).toBeNull();

    expect(bridge.consumeToolResult('FailingTool')).toEqual({
      raw: [{ type: 'text', text: 'boom' }],
      isError: true,
    });
  });

  it.each(['inherit', 'any'])(
    'lists every builder tool under Antigravity size limits (%s model mode)',
    async (mode) => {
      const descriptors = builderToolDescriptors(mode);
      bridge = await startAcpMcpBridge(descriptors);
      client = new Client({ name: 'test-client', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(bridge.url), {
        requestInit: { headers: { Authorization: `Bearer ${bridge.token}` } },
      });
      await client.connect(transport);

      const listed = (await client.listTools()).tools;
      const names = listed.map((tool) => tool.name);
      expect(names).toEqual(descriptors.map((tool) => tool.name));
      for (const required of DROPPED_BY_ANTIGRAVITY_BEFORE_FIT) {
        expect(names).toContain(required);
      }

      for (const tool of listed) {
        expect(acpToolJsonByteLength(tool)).toBeLessThanOrEqual(ACP_MAX_TOOL_JSON_BYTES);
        expect(JSON.stringify(tool.inputSchema)).not.toContain('9007199254740991');
        expect(JSON.stringify(tool.inputSchema)).not.toContain('propertyNames');
        expect(JSON.stringify(tool.inputSchema)).not.toContain('$schema');
      }
      expect(acpToolJsonByteLength({ tools: listed })).toBeLessThanOrEqual(
        ACP_MAX_TOOL_LIST_JSON_BYTES
      );

      const gitPush = listed.find((tool) => tool.name === 'GitPush');
      expect(Object.keys(gitPush.inputSchema.properties)).toEqual(
        expect.arrayContaining(['branch', 'source_branch', 'force', 'reason'])
      );
      const runTask = listed.find((tool) => tool.name === 'RunTask');
      expect(runTask.inputSchema.properties.env.type).toBe('object');
      expect(runTask.inputSchema.properties.env.additionalProperties).toEqual({ type: 'string' });
      const configure = listed.find((tool) => tool.name === 'ConfigureMcpServer');
      expect(configure.inputSchema.properties.description.type).toBe('string');
      expect(configure.inputSchema.properties.headers.additionalProperties).toEqual({
        type: 'string',
      });
    }
  );
});
