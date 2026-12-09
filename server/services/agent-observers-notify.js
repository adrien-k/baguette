/**
 * Wake up every observer of an agent when its turn reaches a notable state.
 *
 * `agent_observers` rows unify the two wake-up scenarios:
 * - a subagent whose parent used StartSubagent `notify_parent: true` (same-session pair)
 * - a cross-session watch (session A's primary agent observing session B's primary agent)
 *
 * The server injects a `baguette` user message per observer agent — starting (or queueing)
 * the observer's next turn — with the observed agent's terminal status and a summary of its
 * last assistant message. `notify_on: 'once'` rows are consumed by the first notification.
 *
 * Manual stops ping watchers too (`status: 'stopped'`). Callers pass
 * `excludeObserverAgentIds` for ancestors that originated the stop by propagation, so
 * that parent is not woken for a stop it already caused.
 *
 * A new user message on the observed agent also pings watchers, with the message source,
 * so they know something else is driving that agent. The sender agent is excluded.
 * These pings do not consume `notify_on: 'once'` rows (those still mark a turn-end wake).
 * The wake-up message itself is not announced again (`_skipObserverNotify`).
 */
import logger from '../logger.js';
import { notifyAgentObserverRowChange } from './agents-db.js';
import { normalizeUserPayloadForStorage } from '../../shared/normalize-user-payload.js';
import {
  isBaguetteUserMessage,
  isLoopUserMessage,
  isMcpUserMessage,
  isTurnStartingUserMessage,
} from '../../shared/turn-model.js';
import { sessionMessageIdentity } from './feathers/message-create-fields.js';
import { lastPersistedAgentError, normalizeAgentErrorMessage } from './agent-error-message.js';
import { isGlobalSession } from '../../shared/session-scope.js';

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return null;
  const text = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n\n')
    .trim();
  return text || null;
}

/**
 * Plain-text summary of one assistant row (null when it has no user-visible text).
 * Cursor stores text on `blocks`; Claude stores it on `message.content` or `content`.
 */
function assistantSummaryText(row) {
  if (!row?.message_json) return null;
  try {
    const parsed = JSON.parse(row.message_json);
    const fromBlocks = textFromBlocks(parsed?.blocks);
    if (fromBlocks) return fromBlocks;
    const content = parsed?.message?.content ?? parsed?.content;
    if (typeof content === 'string') {
      const text = content.trim();
      return text || null;
    }
    return textFromBlocks(content);
  } catch {
    // Malformed row — report the status without a summary.
  }
  return null;
}

/** Latest assistant text for the turn that just ended (null when that turn wrote none). */
async function latestAssistantSummary(db, observedAgent, turnId) {
  let query = db('session_messages')
    .where({
      session_id: observedAgent.session_id,
      agent_id: observedAgent.id,
      type: 'assistant',
    })
    .orderBy('id', 'desc');
  if (turnId != null) query = query.where({ turn_id: turnId });
  // A turn can flush thinking-only rows after its last text block.
  const rows = await query.limit(turnId != null ? 40 : 1);
  for (const row of rows) {
    const text = assistantSummaryText(row);
    if (text) return text;
  }
  return null;
}

function truncate(text, maxLen = 4000) {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

/** Message-title label (kept identical to the pre-observer subagent notify titles). */
function observedTitleLabel(observedAgent, observedSession) {
  if (observedAgent.agent_type === 'subagent') {
    return `Subagent ${observedAgent.name}`;
  }
  if (observedAgent.agent_type === 'reviewer') {
    return 'Reviewer';
  }
  return `Session "${observedSession?.label ?? ''}"`;
}

/** Content label with ref / session id for disambiguation. */
function observedLabel(observedAgent, observedSession) {
  if (observedAgent.agent_type === 'subagent') {
    const ref = observedAgent.ref != null ? `#${observedAgent.ref} ` : '';
    return `Subagent ${ref}"${observedAgent.name}"`;
  }
  if (observedAgent.agent_type === 'reviewer') {
    const ref = observedAgent.ref != null ? ` #${observedAgent.ref}` : '';
    return `Reviewer${ref}`;
  }
  const label = observedSession?.label ? ` "${observedSession.label}"` : '';
  const id = observedSession?.id != null ? ` (#${observedSession.id})` : '';
  return `Session${label}${id}`;
}

function openingLine(label, { status, awaitingUser }) {
  if (awaitingUser) return `${label} is waiting for user input.`;
  if (status === 'stopped') return `${label} was stopped.`;
  return `${label} finished with status ${status}.`;
}

function buildNotifyContent(
  observedAgent,
  observedSession,
  { status, awaitingUser, summary, queued, errorText }
) {
  const label = observedLabel(observedAgent, observedSession);
  const lines = [openingLine(label, { status, awaitingUser })];
  if (observedAgent.agent_type !== 'subagent') {
    lines.push(`See /sessions/${observedSession?.id}.`);
  }
  if (!awaitingUser && errorText) lines.push('', 'Error:', '', truncate(errorText));
  if (summary) lines.push('', 'Last message:', '', truncate(summary));
  else if (!awaitingUser) lines.push('', 'No assistant message was recorded for the turn.');
  if (!awaitingUser && queued > 0) {
    lines.push(
      '',
      `There ${queued === 1 ? 'is 1 queued message' : `are ${queued} queued messages`} for this agent.`
    );
  }
  return lines.join('\n');
}

function buildNotifyTitle(observedAgent, observedSession, { awaitingUser, status }) {
  const label = observedTitleLabel(observedAgent, observedSession);
  if (awaitingUser) return `${label} is waiting for user input`;
  if (status === 'stopped') return `${label} was stopped`;
  return `${label} finished`;
}

function userMessageText(parsed) {
  if (!parsed) return null;
  const content = parsed.content ?? parsed.message?.content;
  if (typeof content === 'string') {
    const text = content.trim();
    return text || null;
  }
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n\n')
    .trim();
  return text || null;
}

/** Who sent a user message, for the watcher ping. */
export function userMessageSourceLabel(parsed) {
  if (isMcpUserMessage(parsed)) {
    const sender = parsed.mcp_sender;
    if (sender?.kind === 'session') {
      const agent = sender.agent_name ? `Agent "${sender.agent_name}"` : 'an agent';
      const session = sender.session_label ? ` in session "${sender.session_label}"` : '';
      const id = sender.session_id != null ? ` (#${sender.session_id})` : '';
      return `${agent}${session}${id}`;
    }
    if (sender?.kind === 'external') {
      return sender.label ? `external MCP "${sender.label}"` : 'external MCP';
    }
    return 'MCP';
  }
  if (isLoopUserMessage(parsed)) return 'a loop';
  if (isBaguetteUserMessage(parsed)) {
    return parsed.title ? `Baguette (${parsed.title})` : 'Baguette';
  }
  if (parsed?.subtype === 'ask_user_answer') return 'the user (answer)';
  if (parsed?.subtype === 'plan_proceed') return 'the user (plan confirmation)';
  if (parsed?.subtype === 'git_push_outcome') return 'a Git push approval';
  return 'the user';
}

function buildUserMessageNotifyContent(observedAgent, observedSession, parsed) {
  const label = observedLabel(observedAgent, observedSession);
  const lines = [`${label} received a new user message from ${userMessageSourceLabel(parsed)}.`];
  if (observedAgent.agent_type !== 'subagent') {
    lines.push(`See /sessions/${observedSession?.id}.`);
  }
  const excerpt = userMessageText(parsed);
  if (excerpt) lines.push('', 'Message:', '', truncate(excerpt));
  return lines.join('\n');
}

function buildUserMessageNotifyTitle(observedAgent, observedSession) {
  return `${observedTitleLabel(observedAgent, observedSession)} received a user message`;
}

/** Sender stamp so the watcher chat can link back to the observed agent. */
function observedMcpSender(observedAgent, observedSession) {
  return {
    kind: 'session',
    session_id: observedSession.id,
    session_label: (observedSession.label ?? '').trim() || `Session ${observedSession.id}`,
    is_global: !!observedSession.is_global,
    repo_id: observedSession.repo_id ?? null,
    agent_id: observedAgent.id,
    ...(observedAgent.ref != null ? { agent_ref: observedAgent.ref } : {}),
    ...(observedAgent.name ? { agent_name: observedAgent.name } : {}),
  };
}

/**
 * Live observers, minus the agent itself and any caller-excluded ids
 * (propagation origins, or the agent that sent the user message).
 */
async function observersToNotify(db, observedAgent, excludeObserverAgentIds) {
  const exclude = new Set(excludeObserverAgentIds ?? []);
  return (await listAgentObservers(db, observedAgent.id)).filter(
    (row) => row.id !== observedAgent.id && !exclude.has(row.id)
  );
}

/** Live (non-archived-session) observers of an agent row. */
async function listAgentObservers(db, agentId) {
  return db('agent_observers as ao')
    .join('agents as oa', 'oa.id', 'ao.observer_agent_id')
    .join('sessions as os', 'os.id', 'oa.session_id')
    .where('ao.agent_id', agentId)
    .whereNull('os.archived_at')
    .select('ao.id as observer_row_id', 'ao.notify_on', 'oa.*');
}

/**
 * User messages that mean someone is driving the agent. Observer wake-ups are not
 * included — those are announced with `_skipObserverNotify` and must not cascade.
 */
export function isObserverVisibleUserMessage(parsed) {
  if (!isTurnStartingUserMessage(parsed)) return false;
  if (parsed.legacy_tool_result_carrier) return false;
  return true;
}

/** Agent id stamped on an MCP user message, when another agent sent it. */
export function mcpSenderAgentId(parsed) {
  const id = Number(parsed?.mcp_sender?.agent_id);
  if (!Number.isFinite(id)) return null;
  return id;
}

/** Count queued turn messages for an agent (used in wake-up content). */
async function countQueuedTurnMessages(db, agentId) {
  const row = await db('queued_messages')
    .where({ agent_id: agentId, kind: 'turn' })
    .count('id as count')
    .first();
  return Number(row?.count ?? 0);
}

async function resolveSubagentParentTurnId(
  db,
  observedAgent,
  { turnId = null, fallbackParentTurnId = null } = {}
) {
  if (turnId != null) {
    const msg = await db('session_messages')
      .where({
        session_id: observedAgent.session_id,
        agent_id: observedAgent.id,
        turn_id: turnId,
        type: 'user',
      })
      .whereNotNull('parent_turn_id')
      .orderBy('id', 'desc')
      .select('parent_turn_id')
      .first();
    if (msg?.parent_turn_id != null) return Number(msg.parent_turn_id);
  }
  const fallback = fallbackParentTurnId ?? observedAgent.parent_turn_id;
  return fallback != null ? Number(fallback) : null;
}

/**
 * When a subagent finishes and wakes its parent agent (`observer`), propagate any
 * per-turn `notify_parent_agent_id` from the parent turn that spawned or messaged
 * this subagent onto the wake-up message so the original watcher (e.g. a global
 * orchestrator) receives the parent's end-of-turn response once it finishes
 * handling the subagent.
 */
async function resolvePropagatedTurnParentAgentId(
  db,
  observedAgent,
  observer,
  userId,
  { turnId = null, fallbackParentTurnId = null } = {}
) {
  if (
    observedAgent.agent_type !== 'subagent' ||
    observedAgent.parent_agent_id == null ||
    Number(observer.id) !== Number(observedAgent.parent_agent_id)
  ) {
    return null;
  }

  const parentTurnId = await resolveSubagentParentTurnId(db, observedAgent, {
    turnId,
    fallbackParentTurnId,
  });
  if (parentTurnId == null) return null;

  const turnMessages = await db('session_messages')
    .where({
      session_id: observedAgent.session_id,
      agent_id: observer.id,
      turn_id: parentTurnId,
      type: 'user',
    })
    .whereNotNull('notify_parent_agent_id')
    .orderBy('id', 'desc')
    .select('notify_parent_agent_id');
  if (!turnMessages.length) return null;

  const existingObservers = await db('agent_observers')
    .where({ agent_id: observer.id })
    .select('observer_agent_id');
  const existingObserverIds = new Set(existingObservers.map((r) => Number(r.observer_agent_id)));

  const seen = new Set();
  for (const row of turnMessages) {
    const candidateId = Number(row.notify_parent_agent_id);
    if (!Number.isFinite(candidateId) || seen.has(candidateId)) continue;
    seen.add(candidateId);
    if (candidateId === Number(observer.id) || candidateId === Number(observedAgent.id)) continue;
    if (existingObserverIds.has(candidateId)) continue;

    const target = await db('agents').where({ id: candidateId }).first();
    if (!target) continue;
    const targetSession = await db('sessions')
      .where({ id: target.session_id, user_id: userId })
      .whereNull('archived_at')
      .first();
    if (!targetSession) continue;
    if (
      Number(target.session_id) !== Number(observer.session_id) &&
      !isGlobalSession(targetSession)
    ) {
      continue;
    }
    return candidateId;
  }
  return null;
}

/**
 * Inject a `baguette` user message into every observer session. Internal call —
 * bypasses subagent MCP-only guards (provider-less params) and starts/queues the
 * observer's next turn via the normal message dispatch path.
 *
 * @param {import('feathers').Application} app
 * @param {object} observedAgent - `agents` row whose turn reached a notable state
 * @param {number} userId - owner id of the observed session (message author)
 * @param {{ status?: 'completed' | 'failed' | 'stopped', awaitingUser?: boolean, excludeObserverAgentIds?: number[], turnId?: number | null }} opts
 */
export async function notifyAgentObservers(
  app,
  observedAgent,
  userId,
  { status, awaitingUser = false, excludeObserverAgentIds = [], turnId = null } = {}
) {
  if (!observedAgent?.id || (!status && !awaitingUser)) return;
  const db = app.get('db');
  const observers = await observersToNotify(db, observedAgent, excludeObserverAgentIds);
  if (!observers.length) return;

  const observedSession = await db('sessions').where({ id: observedAgent.session_id }).first();
  if (!observedSession || observedSession.archived_at) return;

  const summaryTurnId = turnId ?? observedAgent.active_turn_id ?? null;
  const summary = await latestAssistantSummary(db, observedAgent, summaryTurnId);
  const queued = await countQueuedTurnMessages(db, observedAgent.id);
  let errorText = null;
  if ((status ?? observedAgent.status) === 'failed') {
    errorText =
      normalizeAgentErrorMessage(observedAgent.error_message) ??
      (await lastPersistedAgentError(db, observedAgent));
  }

  // One failing observer must not abort the whole fan-out or block the rest:
  // deliver each wake-up independently and keep going.
  let delivered = 0;
  const deliveredOnceRowIds = [];
  for (const observer of observers) {
    try {
      const content = buildNotifyContent(observedAgent, observedSession, {
        status,
        awaitingUser,
        summary,
        queued,
        errorText,
      });
      const payload = normalizeUserPayloadForStorage({
        type: 'user',
        source: 'baguette',
        title: buildNotifyTitle(observedAgent, observedSession, { awaitingUser, status }),
        mcp_sender: observedMcpSender(observedAgent, observedSession),
        message: { role: 'user', content },
      });

      const propagatedParentId = !awaitingUser
        ? await resolvePropagatedTurnParentAgentId(db, observedAgent, observer, userId, {
            turnId: summaryTurnId,
          })
        : null;

      await app.service('messages').create(
        {
          session_id: observer.session_id,
          type: 'user',
          subtype: 'baguette',
          message_json: JSON.stringify(payload),
          ...sessionMessageIdentity(observer),
          ...(propagatedParentId != null ? { notify_parent_agent_id: propagatedParentId } : {}),
        },
        { provider: undefined, user: { id: userId }, _skipObserverNotify: true }
      );
      delivered += 1;
      if (observer.notify_on === 'once') deliveredOnceRowIds.push(observer.observer_row_id);
    } catch (err) {
      logger.warn(
        {
          observedAgentId: observedAgent.id,
          observerAgentId: observer.id,
          observerSessionId: observer.session_id,
          err: err?.message,
        },
        'Failed to deliver agent observer wake-up — skipping this observer'
      );
    }
  }

  // `notify_on: 'once'` rows are consumed by their first *delivered* notification:
  // a failed delivery keeps its row so the next notable transition retries, and the
  // observer still gets exactly one ping.
  if (deliveredOnceRowIds.length) {
    try {
      const consumed = await db('agent_observers')
        .where({ agent_id: observedAgent.id, notify_on: 'once' })
        .whereIn('id', deliveredOnceRowIds)
        .select('id', 'agent_id', 'observer_agent_id');
      if (consumed.length) {
        await db('agent_observers')
          .whereIn(
            'id',
            consumed.map((row) => row.id)
          )
          .delete();
        for (const row of consumed) {
          notifyAgentObserverRowChange({
            event: 'removed',
            id: row.id,
            agent_id: row.agent_id,
            observer_agent_id: row.observer_agent_id,
          });
        }
      }
    } catch (err) {
      logger.warn(
        { agentId: observedAgent.id, err: err?.message },
        'Failed to consume delivered once observer rows'
      );
    }
  }

  logger.info(
    { agentId: observedAgent.id, observers: observers.length, delivered, status, awaitingUser },
    'Notified agent observers of turn state'
  );
}

/**
 * One-shot: user/queued messages stamped with `notify_parent_agent_id` get the
 * child's last assistant message posted to that parent when this turn ends.
 * Completed/failed only notify stamps on this turn's sent user messages.
 * Stopped also notifies stamps still sitting on queued rows (they will not run).
 */
export async function notifyMessageParentAgents(
  app,
  observedAgent,
  userId,
  { status, turnId = null } = {}
) {
  if (!observedAgent?.id) return;
  if (status !== 'completed' && status !== 'failed' && status !== 'stopped') return;
  const db = app.get('db');
  const summaryTurnId = turnId ?? observedAgent.active_turn_id ?? null;

  let sentQuery = db('session_messages')
    .where({
      session_id: observedAgent.session_id,
      agent_id: observedAgent.id,
      type: 'user',
      notify_parent_delivered: false,
    })
    .whereNotNull('notify_parent_agent_id');
  if (summaryTurnId != null) sentQuery = sentQuery.andWhere({ turn_id: summaryTurnId });
  else if (status !== 'stopped') return;
  const sentRows = await sentQuery;

  const queuedRows =
    status === 'stopped'
      ? await db('queued_messages')
          .where({ session_id: observedAgent.session_id, agent_id: observedAgent.id })
          .whereNotNull('notify_parent_agent_id')
      : [];

  const parentIds = [
    ...new Set(
      [...sentRows, ...queuedRows]
        .map((row) => Number(row.notify_parent_agent_id))
        .filter((id) => Number.isFinite(id) && id !== Number(observedAgent.id))
    ),
  ];
  if (!parentIds.length) return;

  const observedSession = await db('sessions').where({ id: observedAgent.session_id }).first();
  if (!observedSession || observedSession.archived_at) return;

  const summary = await latestAssistantSummary(db, observedAgent, summaryTurnId);
  const queued = await countQueuedTurnMessages(db, observedAgent.id);
  let errorText = null;
  if ((status ?? observedAgent.status) === 'failed') {
    errorText =
      normalizeAgentErrorMessage(observedAgent.error_message) ??
      (await lastPersistedAgentError(db, observedAgent));
  }

  const parents = await db('agents').whereIn('id', parentIds);
  const parentById = new Map(parents.map((row) => [Number(row.id), row]));
  const parentSessions = await db('sessions').whereIn('id', [
    ...new Set(parents.map((row) => row.session_id)),
  ]);
  const parentSessionById = new Map(parentSessions.map((row) => [Number(row.id), row]));

  const content = buildNotifyContent(observedAgent, observedSession, {
    status,
    awaitingUser: false,
    summary,
    queued,
    errorText,
  });
  const title = buildNotifyTitle(observedAgent, observedSession, { awaitingUser: false, status });

  let delivered = 0;
  const deliveredParentIds = new Set();
  for (const parentId of parentIds) {
    const parent = parentById.get(parentId);
    const parentSession = parent ? parentSessionById.get(Number(parent.session_id)) : null;
    if (!parent || !parentSession || parentSession.archived_at) continue;
    try {
      const parentMessageRow = [...sentRows, ...queuedRows].find(
        (row) => Number(row.notify_parent_agent_id) === parentId && row.parent_turn_id != null
      );
      const propagatedParentId = await resolvePropagatedTurnParentAgentId(
        db,
        observedAgent,
        parent,
        userId,
        {
          turnId: summaryTurnId,
          fallbackParentTurnId: parentMessageRow?.parent_turn_id ?? null,
        }
      );
      const payload = normalizeUserPayloadForStorage({
        type: 'user',
        source: 'baguette',
        title,
        mcp_sender: observedMcpSender(observedAgent, observedSession),
        message: { role: 'user', content },
      });
      await app.service('messages').create(
        {
          session_id: parent.session_id,
          type: 'user',
          subtype: 'baguette',
          message_json: JSON.stringify(payload),
          ...sessionMessageIdentity(parent),
          ...(propagatedParentId != null ? { notify_parent_agent_id: propagatedParentId } : {}),
        },
        { provider: undefined, user: { id: userId }, _skipObserverNotify: true }
      );
      delivered += 1;
      deliveredParentIds.add(parentId);
    } catch (err) {
      logger.warn(
        {
          observedAgentId: observedAgent.id,
          observerAgentId: parentId,
          err: err?.message,
        },
        'Failed to deliver message-parent wake-up — skipping this parent'
      );
    }
  }

  if (deliveredParentIds.size) {
    const ids = [...deliveredParentIds];
    try {
      if (sentRows.length) {
        await db('session_messages')
          .whereIn(
            'id',
            sentRows
              .filter((row) => deliveredParentIds.has(Number(row.notify_parent_agent_id)))
              .map((row) => row.id)
          )
          .update({ notify_parent_delivered: true });
      }
      if (queuedRows.length) {
        await db('queued_messages')
          .whereIn(
            'id',
            queuedRows
              .filter((row) => deliveredParentIds.has(Number(row.notify_parent_agent_id)))
              .map((row) => row.id)
          )
          .update({ notify_parent_agent_id: null });
      }
    } catch (err) {
      logger.warn(
        { agentId: observedAgent.id, parentIds: ids, err: err?.message },
        'Failed to clear notify_parent_agent_id after delivery'
      );
    }
  }

  logger.info(
    { agentId: observedAgent.id, parents: parentIds.length, delivered, status },
    'Notified message parent agents of turn end'
  );
}

/**
 * Tell watchers that a new user message is driving the observed agent.
 * Does not consume `notify_on: 'once'` rows.
 *
 * @param {import('feathers').Application} app
 * @param {object} observedAgent
 * @param {number} userId
 * @param {{ parsed: object, excludeObserverAgentIds?: number[] }} opts
 */
export async function notifyAgentObserversOfUserMessage(
  app,
  observedAgent,
  userId,
  { parsed, excludeObserverAgentIds = [] } = {}
) {
  if (!observedAgent?.id || !isObserverVisibleUserMessage(parsed)) return;
  const db = app.get('db');
  const observers = await observersToNotify(db, observedAgent, excludeObserverAgentIds);
  if (!observers.length) return;

  const observedSession = await db('sessions').where({ id: observedAgent.session_id }).first();
  if (!observedSession || observedSession.archived_at) return;

  const content = buildUserMessageNotifyContent(observedAgent, observedSession, parsed);
  const title = buildUserMessageNotifyTitle(observedAgent, observedSession);
  let delivered = 0;
  for (const observer of observers) {
    try {
      const payload = normalizeUserPayloadForStorage({
        type: 'user',
        source: 'baguette',
        title,
        mcp_sender: observedMcpSender(observedAgent, observedSession),
        message: { role: 'user', content },
      });
      await app.service('messages').create(
        {
          session_id: observer.session_id,
          type: 'user',
          subtype: 'baguette',
          message_json: JSON.stringify(payload),
          ...sessionMessageIdentity(observer),
        },
        { provider: undefined, user: { id: userId }, _skipObserverNotify: true }
      );
      delivered += 1;
    } catch (err) {
      logger.warn(
        {
          observedAgentId: observedAgent.id,
          observerAgentId: observer.id,
          observerSessionId: observer.session_id,
          err: err?.message,
        },
        'Failed to deliver user-message observer wake-up — skipping this observer'
      );
    }
  }

  logger.info(
    { agentId: observedAgent.id, observers: observers.length, delivered },
    'Notified agent observers of a user message'
  );
}
