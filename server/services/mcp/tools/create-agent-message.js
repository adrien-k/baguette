import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { requireOwnedSessionById, buildMcpUserMessageJson } from '../lib/session-resolution.js';
import { resolveMcpMessageSender } from '../lib/mcp-message-sender.js';
import { getAgentById, getAgentBySessionRef } from '../../agents-db.js';
import { sessionMessageIdentity } from '../../feathers/message-create-fields.js';

async function resolveMessageAgent(db, sessionId, { agent_id, agent_ref }) {
  if (agent_id != null && agent_ref != null) {
    const byId = await getAgentById(db, agent_id);
    if (!byId || byId.session_id !== sessionId) return { error: 'Agent not found' };
    if (Number(byId.ref) !== Number(agent_ref)) {
      return { error: 'agent_id and agent_ref refer to different agents' };
    }
    return { agent: byId };
  }
  if (agent_id != null) {
    const agent = await getAgentById(db, agent_id);
    if (!agent || agent.session_id !== sessionId) return { error: 'Agent not found' };
    return { agent };
  }
  if (agent_ref != null) {
    const agent = await getAgentBySessionRef(db, sessionId, agent_ref);
    if (!agent) return { error: 'Agent not found' };
    return { agent };
  }
  const agent = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
  if (!agent) return { error: 'Agent not found' };
  return { agent };
}

export function createCreateAgentMessageTool(ctx) {
  const { app, userId } = ctx;
  return {
    name: 'CreateAgentMessage',
    description:
      'IMPORTANT: Do not use this tool unless the user explicitly asks you to send or schedule a message to an agent. ' +
      'Send a user message now, or schedule it with send_at (ISO timestamp in the future). ' +
      'You may post to any of your sessions (session_id must belong to your account). ' +
      'Omit agent_id and agent_ref to message that session’s primary builder. ' +
      'Immediate sends while the agent is running are queued for the next turn, like the UI Send button. ' +
      'Set force to deliver into the active turn now (steering), same as force-send in chat. ' +
      'Uses that agent’s stored configuration and model (no preset_model_id or other model overrides).',
    schema: {
      session_id: z.number().int().describe('Target session id'),
      text: z.string().trim().min(1).describe('User message text (non-empty)'),
      agent_id: z
        .number()
        .int()
        .optional()
        .describe('Agent database id. Omit with agent_ref to message the primary builder'),
      agent_ref: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Session-relative agent ref from ListAgents. Omit with agent_id for the primary builder'
        ),
      send_at: z
        .string()
        .optional()
        .describe('ISO timestamp — deliver at this time instead of sending immediately'),
      force: z
        .boolean()
        .optional()
        .describe(
          'When sending immediately while the agent is already running: steer into the active turn instead of queueing for the next turn'
        ),
    },
    handler: async (args) => {
      const { session_id, text, send_at, force, agent_id, agent_ref } = args;
      const body = String(text ?? '').trim();
      if (!body) return fail('text is required');
      const owned = await requireOwnedSessionById(app, session_id, userId);
      if (owned.error) return fail(owned.error);

      const db = app.get('db');
      const resolved = await resolveMessageAgent(db, session_id, { agent_id, agent_ref });
      if (resolved.error) return fail(resolved.error);
      const agent = resolved.agent;
      if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') {
        return fail('Only builder and subagent agents accept messages');
      }

      let identity;
      try {
        identity = sessionMessageIdentity(agent);
      } catch (err) {
        return fail(err.message);
      }

      const mcpSender = await resolveMcpMessageSender(db, ctx);
      const message_json = buildMcpUserMessageJson(body, mcpSender);
      const userParams = { provider: 'rest', user: { id: userId } };
      const targetMeta = {
        session_id,
        session_label: (owned.session.label ?? '').trim() || `Session ${session_id}`,
        is_global: !!owned.session.is_global,
        repo_id: owned.session.repo_id ?? null,
        agent_id: agent.id,
        ...(agent.ref != null ? { agent_ref: agent.ref } : {}),
        ...(agent.name ? { agent_name: agent.name } : {}),
      };

      if (send_at) {
        try {
          const row = await app
            .service('queued-messages')
            .schedule({ session_id, message_json, send_at, ...identity }, { user: { id: userId } });
          return ok({
            scheduled: true,
            queued_message_id: row.id,
            send_at: row.send_at,
            ...targetMeta,
          });
        } catch (err) {
          return fail(err.message);
        }
      }

      try {
        const result = await app.service('messages').create(
          {
            session_id,
            type: 'user',
            subtype: 'mcp',
            message_json,
            ...identity,
            ...(force ? { force: true } : {}),
          },
          userParams
        );
        if (result?.queued) {
          return ok({ queued: true, ...targetMeta });
        }
        return ok({ message_id: result.id, ...targetMeta });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
