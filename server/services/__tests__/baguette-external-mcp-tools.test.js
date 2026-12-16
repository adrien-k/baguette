import { describe, it, expect } from 'vitest';
import {
  EXTERNAL_MCP_EXCLUDED_TOOLS,
  EXTERNAL_MCP_WRITE_TOOLS,
} from '../../../shared/session-scope.js';
import { buildBaseAgentTools } from '../mcp/registries/base_agent.js';
import { buildExternalMcpToolList } from '../baguette-account-mcp-tools.js';
import { MCP_CLIENT_READ_ONLY_ERROR } from '../mcp/lib/result.js';

const app = {
  service: (name) => {
    if (name === 'users') {
      return { get: async () => ({ id: 1 }) };
    }
    throw new Error(`unexpected service ${name}`);
  },
};

describe('buildExternalMcpToolList', () => {
  it('omits in-session-only orchestration tools', () => {
    const tools = buildExternalMcpToolList({ id: 1 }, app);
    const names = tools.map((t) => t.name);
    for (const name of EXTERNAL_MCP_EXCLUDED_TOOLS) {
      expect(names).not.toContain(name);
    }
  });

  it('still exposes cross-session steering and discovery', () => {
    const tools = buildExternalMcpToolList({ id: 1 }, app);
    const names = tools.map((t) => t.name);
    expect(names).toContain('CreateSession');
    expect(names).toContain('CreateAgentMessage');
    expect(names).toContain('SearchSessions');
    expect(names).toContain('ListAgents');
  });

  it('in-session base layer includes excluded tools for agents with callerSession', () => {
    const tools = buildBaseAgentTools({ id: 1 }, app);
    const names = tools.map((t) => t.name);
    expect(names).toContain('StartSubagent');
    expect(names).toContain('WatchAgent');
  });

  it('omits write tools for a read-only MCP client', () => {
    const tools = buildExternalMcpToolList({ id: 1 }, app, { readOnly: true });
    const names = tools.map((t) => t.name);
    for (const name of EXTERNAL_MCP_WRITE_TOOLS) {
      expect(names).not.toContain(name);
    }
    expect(names).toContain('SearchSessions');
    expect(names).toContain('ListRepos');
  });

  it('rejects write tools if invoked while read-only', async () => {
    const tools = buildBaseAgentTools({ id: 1 }, app, { readOnly: true });
    const create = tools.find((t) => t.name === 'CreateSession');
    const result = await create.handler({ is_global: true, initial_prompt: 'hi' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe(MCP_CLIENT_READ_ONLY_ERROR);
  });

  it('filters ListRepos to the MCP client allowed repositories', async () => {
    const repoApp = {
      service: (name) => {
        if (name === 'repos') {
          return {
            find: async () => ({
              data: [
                { id: 1, full_name: 'acme/one', default_branch: 'main', session_count: 0 },
                { id: 2, full_name: 'acme/two', default_branch: 'main', session_count: 0 },
              ],
            }),
          };
        }
        if (name === 'users') {
          return { get: async () => ({ id: 1 }) };
        }
        throw new Error(`unexpected service ${name}`);
      },
    };
    const tools = buildExternalMcpToolList({ id: 1 }, repoApp, {
      allowedRepoIds: new Set([2]),
    });
    const list = tools.find((t) => t.name === 'ListRepos');
    const parsed = JSON.parse((await list.handler()).content[0].text);
    expect(parsed.repos.map((r) => r.id)).toEqual([2]);
  });
});
