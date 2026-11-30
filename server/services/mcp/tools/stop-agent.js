import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { requireOwnedSessionById } from '../lib/session-resolution.js';
import { resolveAgentInSession } from '../lib/subagent-resolution.js';

export function createStopAgentTool(ctx) {
  const { app, userId, userParams, callerSession, callerAgent } = ctx;
  return {
    name: 'StopAgent',
    description:
      'Stop a running agent, or the whole session when agent_id and agent_ref are omitted. ' +
      'Omitting the agent stops that session’s running turns (the primary builder and its subagents) without archiving. ' +
      'Pass agent_id or agent_ref to stop that agent and any active child subagents it spawned. ' +
      'session_id defaults to the current session. The user can re-send a message later.',
    schema: {
      session_id: z
        .number()
        .int()
        .optional()
        .describe('Session id (default: current session when running in a repo session)'),
      agent_id: z
        .number()
        .int()
        .optional()
        .describe('Agent database id. Omit with agent_ref to stop the whole session'),
      agent_ref: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Session-relative agent ref from ListAgents. Omit with agent_id to stop the whole session'
        ),
    },
    handler: async ({ session_id, agent_id, agent_ref }) => {
      let targetSessionId = callerSession?.id ?? null;
      if (session_id != null) {
        const { session, error } = await requireOwnedSessionById(
          app,
          session_id,
          userId,
          callerSession
        );
        if (error) return fail(error);
        targetSessionId = session.id;
      }
      if (targetSessionId == null) {
        return fail('Provide session_id');
      }

      const explicitAgent = agent_id != null || agent_ref != null;
      if (!explicitAgent && callerAgent?.agent_type === 'subagent') {
        return fail(
          'Stopping the whole session stays with the parent builder. Pass agent_id or agent_ref to stop one agent.'
        );
      }

      if (!explicitAgent) {
        try {
          await app.service('sessions').stop(targetSessionId, userParams);
          return ok({ stopped: true, session_id: targetSessionId });
        } catch (err) {
          return fail(err.message);
        }
      }

      const db = app.get('db');
      const agent = await resolveAgentInSession(db, targetSessionId, { agent_id, agent_ref });
      if (!agent) return fail('Agent not found');
      try {
        await app.service('agents').stop({ agent_id: agent.id }, userParams);
        return ok({
          stopped: true,
          session_id: targetSessionId,
          agent_id: agent.id,
          agent_ref: agent.ref,
          agent_type: agent.agent_type,
        });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
