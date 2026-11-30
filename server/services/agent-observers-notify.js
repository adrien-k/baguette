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
 */
import logger from '../logger.js';
import { notifyAgentObserverRowChange } from './agents-db.js';
import { normalizeUserPayloadForStorage } from '../../shared/normalize-user-payload.js';
import { sessionMessageIdentity } from './feathers/message-create-fields.js';
import { lastPersistedAgentError, normalizeAgentErrorMessage } from './agent-error-message.js';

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

function buildNotifyContent(
  observedAgent,
  observedSession,
  { status, awaitingUser, summary, queued, errorText }
) {
  const label = observedLabel(observedAgent, observedSession);
  if (awaitingUser) {
    const lines = [`${label} is waiting for user input.`];
    if (observedAgent.agent_type !== 'subagent')
      lines.push(`See /sessions/${observedSession?.id}.`);
    if (summary) lines.push('', 'Last message:', '', truncate(summary));
    return lines.join('\n');
  }
  const lines = [`${label} finished with status ${status}.`];
  if (observedAgent.agent_type !== 'subagent') {
    lines.push(`See /sessions/${observedSession?.id}.`);
  }
  if (errorText) lines.push('', 'Error:', '', truncate(errorText));
  if (summary) lines.push('', 'Last message:', '', truncate(summary));
  else lines.push('', 'No assistant message was recorded for the turn.');
  if (queued > 0) {
    lines.push(
      '',
      `There ${queued === 1 ? 'is 1 queued message' : `are ${queued} queued messages`} for this agent.`
    );
  }
  return lines.join('\n');
}

function buildNotifyTitle(observedAgent, observedSession, { awaitingUser }) {
  const label = observedTitleLabel(observedAgent, observedSession);
  if (awaitingUser) return `${label} is waiting for user input`;
  return `${label} finished`;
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

/** Count queued turn messages for an agent (used in wake-up content). */
async function countQueuedTurnMessages(db, agentId) {
  const row = await db('queued_messages')
    .where({ agent_id: agentId, kind: 'turn' })
    .count('id as count')
    .first();
  return Number(row?.count ?? 0);
}

/**
 * Inject a `baguette` user message into every observer session. Internal call —
 * bypasses subagent MCP-only guards (provider-less params) and starts/queues the
 * observer's next turn via the normal message dispatch path.
 *
 * @param {import('feathers').Application} app
 * @param {object} observedAgent - `agents` row whose turn reached a notable state
 * @param {number} userId - owner id of the observed session (message author)
 * @param {{ status?: 'completed' | 'failed', awaitingUser?: boolean, turnId?: number | null }} opts
 */
export async function notifyAgentObservers(
  app,
  observedAgent,
  userId,
  { status, awaitingUser = false, turnId = null } = {}
) {
  if (!observedAgent?.id || (!status && !awaitingUser)) return;
  const db = app.get('db');
  // Defense in depth: a self-observer row (agent watching its own turns) would
  // re-trigger itself forever — insertAgentObserver rejects them, but skip any
  // legacy row too.
  const observers = (await listAgentObservers(db, observedAgent.id)).filter(
    (row) => row.id !== observedAgent.id
  );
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
        title: buildNotifyTitle(observedAgent, observedSession, { awaitingUser }),
        mcp_sender: {
          kind: 'session',
          session_id: observedSession.id,
          session_label: (observedSession.label ?? '').trim() || `Session ${observedSession.id}`,
          is_global: !!observedSession.is_global,
          repo_id: observedSession.repo_id ?? null,
          agent_id: observedAgent.id,
          ...(observedAgent.ref != null ? { agent_ref: observedAgent.ref } : {}),
          ...(observedAgent.name ? { agent_name: observedAgent.name } : {}),
        },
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
        { provider: undefined, user: { id: userId } }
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
