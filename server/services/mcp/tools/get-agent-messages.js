import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { requireOwnedSessionById } from '../lib/session-resolution.js';
import { packSessionMessagesForMcp, MCP_MESSAGES_PAGE_SIZE } from '../../baguette-mcp-payload.js';
import { getAgentById, getPrimaryBuilderAgent } from '../../agents-db.js';
import { sliceByteRange, validateLogByteRange, DEFAULT_LOG_BYTES } from '../../mcp-pagination.js';

export function createGetAgentMessagesTool(ctx) {
  const { app, userId, callerSession } = ctx;
  return {
    name: 'GetAgentMessages',
    description:
      'List messages for one agent in a session (paginated, 50 per page), or read one message body when message_id is set. ' +
      'Thinking blocks are omitted from assistant messages in the list. ' +
      'Use GetSession for progress checks (agents, queue, tasks, todo/plan rollup) without listing message bodies. ' +
      "Omit agent_id (or pass null) to use the session's primary builder. " +
      'Pass afterMessage with the nextMessageId from the previous page to fetch the next page. ' +
      `Pass message_id to read that message’s message_json (default last ${DEFAULT_LOG_BYTES} bytes; optional startByte and endByte, same as ReadTaskOutput).`,
    schema: {
      session_id: z.number().int().describe('Session numeric id'),
      agent_id: z
        .number()
        .int()
        .nullish()
        .describe('Agent database id. Omit or pass null for the primary builder'),
      message_id: z
        .number()
        .int()
        .optional()
        .describe('Read this message body instead of listing. Must belong to the resolved agent'),
      startByte: z.number().optional().describe('Byte range start when message_id is set'),
      endByte: z.number().optional().describe('Byte range end when message_id is set'),
      types: z
        .array(z.enum(['user', 'assistant', 'tool_call']))
        .optional()
        .describe(
          'Filter by message types when listing (default: user and assistant). Add tool_call to see what the agent ran: tool, status, shortened arguments and result.'
        ),
      afterMessage: z
        .number()
        .int()
        .optional()
        .describe('When listing, return messages with id greater than this message id'),
    },
    handler: async (args) => {
      const {
        session_id,
        types,
        afterMessage,
        message_id: messageId,
        startByte,
        endByte,
        agent_id: agentIdArg,
      } = args;
      if ((startByte != null || endByte != null) && messageId == null) {
        return fail('startByte and endByte require message_id');
      }
      const validationError = validateLogByteRange({ startByte, endByte });
      if (validationError) return fail(validationError);

      const { error } = await requireOwnedSessionById(
        app,
        session_id,
        userId,
        callerSession,
        ctx.getAllowedRepoIds
      );
      if (error) return fail(error);

      const db = app.get('db');
      let agent;
      if (agentIdArg == null) {
        agent = await getPrimaryBuilderAgent(db, session_id);
        if (!agent) return fail('Session has no primary builder');
      } else {
        agent = await getAgentById(db, agentIdArg);
        if (!agent || agent.session_id !== session_id) return fail('Agent not found');
      }

      if (messageId != null) {
        const row = await db('session_messages')
          .where({ id: messageId, session_id, agent_id: agent.id })
          .first();
        if (!row) return fail('Message not found');
        try {
          const {
            log,
            totalBytes,
            startByte: actualStart,
            endByte: actualEnd,
          } = sliceByteRange(row.message_json ?? '', { startByte, endByte });
          return ok({
            session_id,
            agent_id: agent.id,
            message_id: messageId,
            type: row.type,
            subtype: row.subtype ?? null,
            created_at: row.created_at,
            totalBytes,
            startByte: actualStart,
            endByte: actualEnd,
            message_json: log,
          });
        } catch (err) {
          return fail(err.message);
        }
      }

      const typeFilter = types?.length ? types : ['user', 'assistant'];
      let query = db('session_messages')
        .where({ session_id, agent_id: agent.id })
        .whereIn('type', typeFilter)
        .orderBy('id', 'asc');

      if (afterMessage != null) query = query.where('id', '>', afterMessage);

      const rows = await query.limit(MCP_MESSAGES_PAGE_SIZE + 1);
      const hasMoreRows = rows.length > MCP_MESSAGES_PAGE_SIZE;
      const pageRows = hasMoreRows ? rows.slice(0, MCP_MESSAGES_PAGE_SIZE) : rows;
      const packed = packSessionMessagesForMcp(pageRows, { hasMoreRows });
      return ok({ session_id, agent_id: agent.id, ...packed });
    },
  };
}
