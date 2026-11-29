/**
 * Live check that Antigravity registers the full Baguette builder catalog.
 * Skips unless SDK_TESTS_ANTIGRAVITY_MODEL or SDK_TESTS_ANTIGRAVITY=1 is set.
 *
 * Before the listing fit, tools/list was ~79KB and Antigravity dropped every
 * tool whose JSON object was 2048 bytes or larger: StartSubagent, CreateSession,
 * RunTask, GitPush, PrWorkflows, PrWorkflowLogs, and ConfigureMcpServer.
 */
import { describe, expect, it } from 'vitest';
import { AcpProcessClient } from '../../acp/acp-client.ts';
import { startAcpMcpBridge } from '../../acp/mcp-bridge.ts';
import { resolveAgyBinary } from '../env.js';
import { buildBaseAgentTools } from '../../../services/mcp/registries/base_agent.js';
import { buildBuilderAgentTools } from '../../../services/mcp/registries/builder_agent.js';
import { readLiveSdkEnv } from '../../../test-utils/sdk-live-env.js';

const env = readLiveSdkEnv('antigravity');

const PREVIOUSLY_DROPPED = [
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

describe.skipIf(!env.enabled)('antigravity MCP tool registration', () => {
  it(
    'registers the builder tools Antigravity used to drop from tools/list',
    { timeout: env.timeoutMs },
    async () => {
      const calls = [];
      const app = stubApp();
      const user = { id: 1, subagent_default_mode: 'any' };
      const session = {
        id: 1,
        user_id: 1,
        session_path: process.cwd(),
        repo_full_name: 'example/repo',
        local_branch: 'main',
        remote_branch: 'main',
      };
      const agent = { id: 1, agent_type: 'builder' };
      const tools = [
        ...buildBaseAgentTools(user, app, { callerSession: session, callerAgent: agent }),
        ...buildBuilderAgentTools(session, app, { agent }),
      ].map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        schema: tool.schema,
        handler: async (args) => {
          calls.push(tool.name);
          return {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, name: tool.name, args }) }],
          };
        },
      }));

      const bridge = await startAcpMcpBridge(tools);
      const client = AcpProcessClient.spawn({
        binary: resolveAgyBinary(),
        cwd: process.cwd(),
      });
      const assistantText = [];
      client.onSessionUpdate((update) => {
        const content = update.update?.content;
        if (update.update?.sessionUpdate === 'agent_message_chunk' && content?.text) {
          assistantText.push(content.text);
        }
      });
      try {
        await client.initialize();
        const acpSession = await client.newSession({
          cwd: process.cwd(),
          mcpServers: [bridge.acpServerConfig],
        });
        const sessionId = acpSession.sessionId;
        expect(sessionId).toBeTruthy();
        await client.prompt({
          sessionId,
          prompt: [
            {
              type: 'text',
              text: [
                'The user explicitly asked you to call each of these baguette MCP tools once, including CreateSession.',
                'Use minimal valid arguments, then stop. Do not use any other tools.',
                'If a tool is not available to you, skip it.',
                PREVIOUSLY_DROPPED.concat('GitFetch').join(', '),
              ].join(' '),
            },
          ],
        });
        await client.closeSession(sessionId);
      } finally {
        await client.close();
        await bridge.close();
      }

      for (const name of PREVIOUSLY_DROPPED) {
        expect(
          calls,
          `Antigravity did not call ${name}; saw ${calls.join(', ')}; assistant: ${assistantText.join('')}`
        ).toContain(name);
      }
    }
  );
});
