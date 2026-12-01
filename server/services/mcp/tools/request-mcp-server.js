import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  assertMcpServerName,
  mcpFlagEnabled,
  parseMcpServersMap,
} from '../../mcp-server-config.js';
import { ok, fail } from '../lib/result.js';

export const REQUEST_MCP_SERVER_AWAITING_APPROVAL_INSTRUCTION =
  'RequestMcpServer is waiting for user approval. The chat card names the server. End your turn now. Do not retry RequestMcpServer. ' +
  'Baguette will message you when the user approves or rejects. After approval the server attaches on the next turn, not this one.';

/** True when this session snapshot already turns the server on. */
export function sessionHasMcpServer(session, serverId) {
  const map = parseMcpServersMap(session?.mcp_servers);
  const id = String(serverId);
  return mcpFlagEnabled(map[id]);
}

export function publicMcpServerSummary(row) {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    url: row.url,
    description: row.description ?? null,
  };
}

/**
 * Resolve a configured server for this user by name (the MCP namespace).
 * @returns {Promise<{ server?: object, error?: string }>}
 */
export async function findUserMcpServerByName(db, userId, name) {
  let trimmed;
  try {
    trimmed = assertMcpServerName(name);
  } catch (err) {
    return { error: err?.message || 'Invalid MCP server name' };
  }
  const row = await db('user_mcp_servers')
    .where({ user_id: userId })
    .whereRaw('LOWER(name) = ?', [trimmed.toLowerCase()])
    .first();
  if (!row) {
    return { error: `MCP server "${trimmed}" was not found for this user.` };
  }
  return { server: row };
}

/** Load a server only when it still belongs to this user. */
export async function loadOwnedMcpServer(db, userId, serverId) {
  const id = Number(serverId);
  if (!userId || !Number.isInteger(id)) return null;
  return db('user_mcp_servers').where({ id, user_id: userId }).first();
}

/** Turn a server on for this session. It is picked up on the next agent turn. */
export async function attachMcpServerToSession(app, session, serverId) {
  await app
    .service('sessions')
    .patch(
      session.id,
      { mcp_servers: { [serverId]: true } },
      { provider: undefined, user: { id: session.user_id } }
    );
}

function requestedName(args) {
  const name = typeof args?.name === 'string' ? args.name.trim() : '';
  const namespace = typeof args?.namespace === 'string' ? args.namespace.trim() : '';
  if (name && namespace && name.toLowerCase() !== namespace.toLowerCase()) {
    return {
      error: 'name and namespace must refer to the same MCP server.',
    };
  }
  return { name: name || namespace };
}

export function createRequestMcpServerTool(ctx) {
  const { app } = ctx;
  return {
    name: 'RequestMcpServer',
    description:
      'Attach an existing MCP server to this session by name (its tool namespace). ' +
      'Call this when the session needs a server the user already configured that is not attached — do not stop or ask them to paste config. ' +
      'If it is already attached, the call succeeds and does not ask again. ' +
      'Otherwise the user must approve. When the result is approval_requested, end your turn and do not retry. ' +
      'After they approve, the server attaches on the next turn. ' +
      'An unknown name is an error. Add a new server with ConfigureMcpServer only when the user wants one created. Pi skips SSE servers.',
    schema: {
      name: z
        .string()
        .optional()
        .describe(
          'Configured MCP server name (the namespace, e.g. the `docs` in `mcp__docs__…`). Case-insensitive. Use this or namespace.'
        ),
      namespace: z
        .string()
        .optional()
        .describe('Alias for name — the MCP namespace. Must match name when both are set.'),
      reason: z.string().optional().describe('Short explanation shown on the approval card.'),
    },
    handler: async (args) => {
      const userId = ctx.userId ?? ctx.session?.user_id;
      if (!userId) return fail('Not authenticated');
      if (!ctx.session?.id) return fail('RequestMcpServer requires a session.');

      const requested = requestedName(args);
      if (requested.error) return fail(requested.error);
      if (!requested.name) return fail('name is required');

      const found = await findUserMcpServerByName(app.get('db'), userId, requested.name);
      if (found.error) return fail(found.error);
      const server = found.server;

      const fresh = ctx.getSession ? await ctx.getSession() : ctx.session;
      if (sessionHasMcpServer(fresh, server.id)) {
        return ok({
          already_attached: true,
          session_enabled: true,
          server: publicMcpServerSummary(server),
          message: `MCP server "${server.name}" is already attached to this session.`,
        });
      }

      const reason =
        typeof args?.reason === 'string' && args.reason.trim() ? args.reason.trim() : null;
      const summary = publicMcpServerSummary(server);
      return ok({
        message:
          'Waiting for the user to approve attaching this MCP server. End your turn and do not retry RequestMcpServer.',
        approval_requested: true,
        status: 'awaiting_mcp_server_approval',
        instruction: REQUEST_MCP_SERVER_AWAITING_APPROVAL_INSTRUCTION,
        request_id: randomUUID(),
        server_id: summary.id,
        ...summary,
        reason,
        ...(summary.transport === 'sse'
          ? {
              pi_note:
                'Pi sessions skip SSE servers; Claude and Cursor still attach them on the next turn.',
            }
          : {}),
      });
    },
  };
}
