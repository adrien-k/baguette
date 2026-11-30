import { z } from 'zod';
import { isGlobalSession } from '../../../../shared/session-scope.js';
import {
  MCP_AWAIT_TIMEOUT_MS,
  mcpAwaitTimeoutMinutes,
} from '../../../../shared/mcp-await-timeout.js';
import { ok, fail } from '../lib/result.js';
import { requireOwnedSessionById, summarizeAssistantMessage } from '../lib/session-resolution.js';
import {
  getPrimaryBuilderAgent,
  isParentAncestorOf,
  notifyParentAgentIds,
} from '../../agents-db.js';
import { resolveAgentInSession } from '../lib/subagent-resolution.js';
import { waitForAgentTurnEnd } from '../../wait-for-agent-turn.js';
import { agentFailureError, hydrateAgentFailureErrors } from '../../agent-error-message.js';

function turnWaitTimeoutMessage(session, agent) {
  const label = session?.label ? ` "${session.label}"` : '';
  const ref = agent?.ref != null ? ` (agent ref ${agent.ref})` : '';
  const minutes = mcpAwaitTimeoutMinutes();
  return (
    `Timed out after ${minutes} minutes waiting for session${label} #${session?.id ?? ''}${ref} to finish its turn. ` +
    'The turn was not cancelled — it keeps running in the background. ' +
    'Check GetSessionStatus or GetAgentMessages, then call WatchAgent again with sync true and end_of_turn true.'
  );
}

async function resolveWatchSession(app, userId, callerSession, sessionId) {
  if (sessionId != null) {
    const owned = await requireOwnedSessionById(app, sessionId, userId, callerSession);
    if (owned.error) return { error: owned.error };
    return { session: owned.session };
  }
  if (callerSession?.id == null) return { error: 'Provide session_id' };
  return { session: callerSession };
}

async function resolveWatchAgent(db, sessionId, { agent_id, agent_ref }) {
  if (agent_id == null && agent_ref == null) {
    const agent = await getPrimaryBuilderAgent(db, sessionId);
    if (!agent) return { error: 'Session has no primary builder' };
    return { agent };
  }
  const agent = await resolveAgentInSession(db, sessionId, { agent_id, agent_ref });
  if (!agent) return { error: 'Agent not found' };
  return { agent };
}

export function createWatchAgentTool(ctx) {
  const { app, userId, userParams, callerSession, callerAgent } = ctx;
  const waitMinutes = mcpAwaitTimeoutMinutes();
  return {
    name: 'WatchAgent',
    description:
      `Subscribe to an agent’s turn-end notifications, or wait inline for the current turn (up to ${waitMinutes} minutes). ` +
      'Omit agent_id and agent_ref to target the session’s primary builder. Omit session_id in a repo session to use the current session. ' +
      'end_of_turn true removes the watcher after the next turn ends (one notification). Omit it to keep watching every turn. ' +
      'sync true waits inline and does not register a watcher — it requires end_of_turn true. On timeout the turn is not cancelled. ' +
      'Only global sessions can subscribe to other sessions; a repo session waits with sync. ' +
      'The subscribe result includes the agent’s current status, because notifications fire only on later transitions. ' +
      'You cannot watch yourself, and wake-up cycles are rejected. Unsubscribe a persistent watch with UnwatchSession. ' +
      'CreateSession(notify_parent: true) already watches the new session’s primary builder.',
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
      end_of_turn: z
        .boolean()
        .optional()
        .describe(
          'When subscribing, drop the watcher after the next turn ends. Required true when sync is true'
        ),
      sync: z
        .boolean()
        .optional()
        .describe(
          'Wait inline for the current turn and do not register a watcher. Requires end_of_turn true'
        ),
    },
    handler: async ({ session_id, agent_id, agent_ref, end_of_turn, sync }) => {
      if (sync === true && end_of_turn !== true) {
        return fail(
          'sync waits inline for the current turn and requires end_of_turn true. It does not register a watcher.'
        );
      }

      const resolvedSession = await resolveWatchSession(app, userId, callerSession, session_id);
      if (resolvedSession.error) return fail(resolvedSession.error);
      const session = resolvedSession.session;
      const db = app.get('db');
      const resolvedAgent = await resolveWatchAgent(db, session.id, { agent_id, agent_ref });
      if (resolvedAgent.error) return fail(resolvedAgent.error);
      const agent = resolvedAgent.agent;
      const explicitAgent = agent_id != null || agent_ref != null;

      if (sync === true) {
        if (explicitAgent && callerAgent?.id != null && callerAgent.id === agent.id) {
          return fail(
            'Cannot wait on yourself — your turn is still running while this tool executes.'
          );
        }
        if (
          explicitAgent &&
          callerAgent?.id != null &&
          (await isParentAncestorOf(db, agent.id, callerAgent.id))
        ) {
          return fail(
            'Cannot wait on a parent agent while your turn is running — that deadlocks with attach.'
          );
        }

        let timedOut = false;
        if (agent.status === 'running') {
          try {
            await waitForAgentTurnEnd(db, agent.id, {
              timeoutMs: MCP_AWAIT_TIMEOUT_MS,
              timeoutMessage: (fresh) => turnWaitTimeoutMessage(session, fresh),
            });
          } catch (err) {
            if (!err.isTurnWaitTimeout) return fail(err.message);
            timedOut = true;
          }
        }

        const fresh = await db('agents').where({ id: agent.id }).first();
        await hydrateAgentFailureErrors(db, [fresh ?? agent]);
        const lastAssistant = await db('session_messages')
          .where({ session_id: session.id, agent_id: agent.id, type: 'assistant' })
          .orderBy('id', 'desc')
          .first();
        const queuedRow = await db('queued_messages')
          .where({ agent_id: agent.id, kind: 'turn' })
          .count('id as count')
          .first();
        const watching = await notifyParentAgentIds(db, [agent.id]);
        return ok({
          session_id: session.id,
          agent_id: agent.id,
          status: fresh?.status ?? agent.status,
          error_message: agentFailureError(fresh ?? agent),
          timed_out: timedOut,
          last_assistant_message: summarizeAssistantMessage(lastAssistant),
          queued_message_count: Number(queuedRow?.count ?? 0),
          notify_watched: watching.has(agent.id),
        });
      }

      if (callerSession?.id == null || callerAgent?.id == null) {
        return fail(
          'Watching requires an in-session agent (caller session and agent); external MCP callers cannot receive wake-ups.'
        );
      }
      if (callerAgent?.agent_type === 'subagent') {
        return fail(
          'Subscribing to turn-end notifications stays with the parent builder. Pass sync true and end_of_turn true to wait inline.'
        );
      }
      if (!isGlobalSession(callerSession)) {
        return fail(
          'Only global sessions can observe other sessions — session watching is the global orchestrator workflow. ' +
            'A repo session cannot watch the sessions it creates; create them without notify_parent, or run the orchestration from a global session. ' +
            'Pass sync true and end_of_turn true to wait inline instead.'
        );
      }

      const notifyOn = end_of_turn === true ? 'once' : 'turn_end';
      try {
        const result = await app.service('agent-observers').watch(
          {
            session_id: session.id,
            observer_session_id: callerSession.id,
            observer_agent_id: callerAgent.id,
            notify_on: notifyOn,
            ...(explicitAgent ? { agent_id: agent.id } : {}),
          },
          userParams
        );

        await hydrateAgentFailureErrors(db, [agent]);
        const lastAssistant = await db('session_messages')
          .where({ session_id: session.id, agent_id: agent.id, type: 'assistant' })
          .orderBy('id', 'desc')
          .first();
        const queuedRow = await db('queued_messages')
          .where({ agent_id: agent.id, kind: 'turn' })
          .count('id as count')
          .first();
        const current = {
          status: agent.status,
          error_message: agentFailureError(agent),
          last_assistant_message: summarizeAssistantMessage(lastAssistant),
          queued_message_count: Number(queuedRow?.count ?? 0),
        };
        return ok({ ...result, observed: current });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
