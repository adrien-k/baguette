import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { resolveWatchAgent, resolveWatchSession } from './watch-agent.js';

export function createUnwatchAgentTool(ctx) {
  const { app, userId, userParams, callerSession } = ctx;
  return {
    name: 'UnwatchAgent',
    description:
      'Stop receiving turn-end notifications for an agent you previously watched ' +
      '(WatchAgent, or CreateSession(notify_parent: true) for that session’s primary builder). ' +
      'Omit agent_id and agent_ref to unwatch the session’s primary builder. Omit session_id in a repo session to use the current session.',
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
        .describe('Agent database id. Omit with agent_ref for the primary builder'),
      agent_ref: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Session-relative agent ref from ListAgents. Omit with agent_id for the primary builder'
        ),
    },
    handler: async ({ session_id, agent_id, agent_ref }) => {
      if (callerSession?.id == null) {
        return fail(
          'Unwatching requires an in-session agent (caller session); external MCP callers cannot hold watches.'
        );
      }
      const resolvedSession = await resolveWatchSession(app, userId, callerSession, session_id);
      if (resolvedSession.error) return fail(resolvedSession.error);
      const session = resolvedSession.session;
      const db = app.get('db');
      const resolvedAgent = await resolveWatchAgent(db, session.id, { agent_id, agent_ref });
      if (resolvedAgent.error) return fail(resolvedAgent.error);
      const agent = resolvedAgent.agent;
      try {
        const result = await app.service('agent-observers').unwatch(
          {
            session_id: session.id,
            observer_session_id: callerSession.id,
            agent_id: agent.id,
          },
          userParams
        );
        return ok({
          ...result,
          session_id: session.id,
          agent_id: agent.id,
        });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
