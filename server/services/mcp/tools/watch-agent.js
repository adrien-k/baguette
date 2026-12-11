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
import { isEndOfMessageTurnFinished, stampNotifyParentAgent } from '../../message-notify-parent.js';
import { notifyMessageParentAgents } from '../../agent-observers-notify.js';

function turnWaitTimeoutMessage(session, agent) {
  const label = session?.label ? ` "${session.label}"` : '';
  const ref = agent?.ref != null ? ` (agent ref ${agent.ref})` : '';
  const minutes = mcpAwaitTimeoutMinutes();
  return (
    `Timed out after ${minutes} minutes waiting for session${label} #${session?.id ?? ''}${ref} to finish its turn. ` +
    'The turn was not cancelled — it keeps running in the background. ' +
    'Check GetSession or GetAgentMessages, then call WatchAgent again with sync true.'
  );
}

export async function resolveWatchSession(app, userId, callerSession, sessionId) {
  if (sessionId != null) {
    const owned = await requireOwnedSessionById(app, sessionId, userId, callerSession);
    if (owned.error) return { error: owned.error };
    return { session: owned.session };
  }
  if (callerSession?.id == null) return { error: 'Provide session_id' };
  return { session: callerSession };
}

export async function resolveWatchAgent(db, sessionId, { agent_id, agent_ref }) {
  if (agent_id == null && agent_ref == null) {
    const agent = await getPrimaryBuilderAgent(db, sessionId);
    if (!agent) return { error: 'Session has no primary builder' };
    return { agent };
  }
  const agent = await resolveAgentInSession(db, sessionId, { agent_id, agent_ref });
  if (!agent) return { error: 'Agent not found' };
  return { agent };
}

async function observedSnapshot(db, session, agent) {
  await hydrateAgentFailureErrors(db, [agent]);
  const lastAssistant = await db('session_messages')
    .where({ session_id: session.id, agent_id: agent.id, type: 'assistant' })
    .orderBy('id', 'desc')
    .first();
  const queuedRow = await db('queued_messages')
    .where({ agent_id: agent.id, kind: 'turn' })
    .count('id as count')
    .first();
  const watching = await notifyParentAgentIds(db, [agent.id]);
  return {
    status: agent.status,
    error_message: agentFailureError(agent),
    last_assistant_message: summarizeAssistantMessage(lastAssistant),
    queued_message_count: Number(queuedRow?.count ?? 0),
    notify_watched: watching.has(agent.id),
  };
}

export function createWatchAgentTool(ctx) {
  const { app, userId, userParams, callerSession, callerAgent } = ctx;
  const waitMinutes = mcpAwaitTimeoutMinutes();
  return {
    name: 'WatchAgent',
    description:
      `Subscribe to an agent’s turn-end notifications, or wait inline (up to ${waitMinutes} minutes). ` +
      'CreateSession(notify_parent: true) and CreateAgentMessage(notify_parent: true) rely on this same mechanism ' +
      '(persistent watch of the new session’s primary builder, or a one-shot stamp on that message) — do not also call WatchAgent after those. ' +
      'Use WatchAgent directly to wait inline (sync true) for a busy agent’s current turn, or to watch a session you did not just create. ' +
      'Omit agent_id and agent_ref to target the session’s primary builder. Omit session_id in a repo session to use the current session. ' +
      'Omit sync (or sync false) to keep watching every turn until UnwatchAgent. ' +
      'sync true waits inline for the current turn of a busy agent and does not register a persistent watcher. ' +
      'On timeout the turn is not cancelled. Only global sessions can subscribe to other sessions; a repo session waits with sync. ' +
      'When a per-repo session creates a session or messages another session, it generally does not need WatchAgent (unless the user explicitly asks to wait for the result). ' +
      'The subscribe result includes the agent’s current status, because notifications fire only on later transitions. ' +
      'You cannot watch yourself, and wake-up cycles are rejected.',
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
      end_of_message_turn: z
        .number()
        .int()
        .optional()
        .describe(
          'Rare: stamp notify_parent on a user message you did not just create, or with sync true wait for that message’s turn. ' +
            'Prefer CreateAgentMessage(notify_parent: true) for follow-ups you send. Omit to watch or wait on the current turn.'
        ),
      sync: z
        .boolean()
        .optional()
        .describe(
          'Wait inline for the current turn and do not register a persistent watcher. Prefer this when the agent is already busy and you need this turn’s outcome.'
        ),
    },
    handler: async ({ session_id, agent_id, agent_ref, end_of_message_turn, sync }, extra) => {
      const resolvedSession = await resolveWatchSession(app, userId, callerSession, session_id);
      if (resolvedSession.error) return fail(resolvedSession.error);
      const session = resolvedSession.session;
      const db = app.get('db');
      const resolvedAgent = await resolveWatchAgent(db, session.id, { agent_id, agent_ref });
      if (resolvedAgent.error) return fail(resolvedAgent.error);
      const agent = resolvedAgent.agent;
      const explicitAgent = agent_id != null || agent_ref != null;
      const messageId = end_of_message_turn != null ? Number(end_of_message_turn) : null;

      if (messageId != null) {
        if (callerAgent?.id == null) {
          if (sync !== true) {
            return fail(
              'end_of_message_turn requires an in-session agent so the child can notify you when that turn ends.'
            );
          }
        } else {
          try {
            const stamped = await stampNotifyParentAgent(db, {
              sessionId: session.id,
              agentId: agent.id,
              messageId,
              parentAgentId: callerAgent.id,
              userId,
            });
            if (stamped.error) return fail(stamped.error);
            const finished = await isEndOfMessageTurnFinished(db, {
              sessionId: session.id,
              agentId: agent.id,
              messageId,
            });
            if (finished && sync !== true) {
              const status =
                agent.status === 'failed' || agent.status === 'stopped'
                  ? agent.status
                  : 'completed';
              await notifyMessageParentAgents(app, agent, userId, {
                status,
                turnId: stamped.sent?.turn_id ?? agent.active_turn_id ?? null,
              });
            }
          } catch (err) {
            return fail(err.message);
          }
        }
      }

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
        const shouldWait =
          messageId != null
            ? !(await isEndOfMessageTurnFinished(db, {
                sessionId: session.id,
                agentId: agent.id,
                messageId,
              }))
            : agent.status === 'running';
        if (shouldWait) {
          try {
            await waitForAgentTurnEnd(db, agent.id, {
              timeoutMs: MCP_AWAIT_TIMEOUT_MS,
              timeoutMessage: (fresh) => turnWaitTimeoutMessage(session, fresh),
              signal: extra?.signal,
              ...(messageId != null
                ? {
                    isDone: () =>
                      isEndOfMessageTurnFinished(db, {
                        sessionId: session.id,
                        agentId: agent.id,
                        messageId,
                      }),
                  }
                : {}),
            });
          } catch (err) {
            if (err.isTurnWaitAborted) {
              return fail('WatchAgent cancelled: agent turn was stopped.');
            }
            if (!err.isTurnWaitTimeout) return fail(err.message);
            timedOut = true;
          }
        }

        const fresh = await db('agents').where({ id: agent.id }).first();
        const snapshot = await observedSnapshot(db, session, fresh ?? agent);
        return ok({
          session_id: session.id,
          agent_id: agent.id,
          timed_out: timedOut,
          ...(messageId != null ? { end_of_message_turn: messageId } : {}),
          ...snapshot,
        });
      }

      if (messageId != null) {
        const fresh = await db('agents').where({ id: agent.id }).first();
        const snapshot = await observedSnapshot(db, session, fresh ?? agent);
        return ok({
          session_id: session.id,
          agent_id: agent.id,
          end_of_message_turn: messageId,
          notify_parent_agent_id: callerAgent.id,
          observed: snapshot,
        });
      }

      if (callerSession?.id == null || callerAgent?.id == null) {
        return fail(
          'Watching requires an in-session agent (caller session and agent); external MCP callers cannot receive wake-ups.'
        );
      }
      if (callerAgent?.agent_type === 'subagent') {
        return fail(
          'Subscribing to turn-end notifications stays with the parent builder. Pass sync true to wait inline.'
        );
      }
      if (!isGlobalSession(callerSession)) {
        return fail(
          'Only global sessions can observe other sessions — session watching is the global orchestrator workflow. ' +
            'A repo session cannot watch the sessions it creates; create them without notify_parent, or run the orchestration from a global session. ' +
            'Pass sync true to wait inline instead.'
        );
      }

      try {
        const result = await app.service('agent-observers').watch(
          {
            session_id: session.id,
            observer_session_id: callerSession.id,
            observer_agent_id: callerAgent.id,
            notify_on: 'turn_end',
            ...(explicitAgent ? { agent_id: agent.id } : {}),
          },
          userParams
        );

        const snapshot = await observedSnapshot(db, session, agent);
        return ok({ ...result, observed: snapshot });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
