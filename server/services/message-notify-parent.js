import { BadRequest } from 'feathers/errors';
import { isGlobalSession } from '../../shared/session-scope.js';
import { getAgentById } from './agents-db.js';

/**
 * Stamp `notify_parent_agent_id` on a sent or queued user message so that when
 * that message's turn ends, the parent receives the child's last assistant text.
 */

export async function assertNotifyParentAgent(db, { parentAgentId, observedAgentId, userId }) {
  const parentId = Number(parentAgentId);
  const observedId = Number(observedAgentId);
  if (!Number.isFinite(parentId) || !Number.isFinite(observedId)) {
    throw new BadRequest('notify_parent_agent_id is invalid');
  }
  if (parentId === observedId) {
    throw new BadRequest('Cannot notify the same agent that owns the message.');
  }
  const parent = await getAgentById(db, parentId);
  if (!parent) throw new BadRequest('notify_parent_agent not found');
  const parentSession = await db('sessions')
    .where({ id: parent.session_id, user_id: userId })
    .first();
  if (!parentSession) throw new BadRequest('notify_parent_agent not found');
  const observed = await getAgentById(db, observedId);
  if (
    observed &&
    Number(parent.session_id) !== Number(observed.session_id) &&
    !isGlobalSession(parentSession)
  ) {
    throw new BadRequest(
      'Only global sessions can observe other sessions — session watching is the global orchestrator workflow.'
    );
  }
  return parent;
}

/**
 * Resolve a WatchAgent `end_of_message_turn` id on the target agent.
 * Matches a queued row (by id or origin_queued_message_id) or a sent user message
 * (by id or origin_queued_message_id).
 */
export async function resolveEndOfMessageTurn(db, { sessionId, agentId, messageId }) {
  const id = Number(messageId);
  if (!Number.isFinite(id)) return { error: 'end_of_message_turn is invalid' };

  const queuedById = await db('queued_messages')
    .where({ id, session_id: sessionId, agent_id: agentId })
    .first();
  const queuedByOrigin = await db('queued_messages')
    .where({ origin_queued_message_id: id, session_id: sessionId, agent_id: agentId })
    .first();
  const sentById = await db('session_messages')
    .where({ id, session_id: sessionId, agent_id: agentId, type: 'user' })
    .first();
  const sentByOrigin = await db('session_messages')
    .where({ origin_queued_message_id: id, session_id: sessionId, agent_id: agentId, type: 'user' })
    .first();

  const queued = queuedById || queuedByOrigin;
  const sent = sentById || sentByOrigin;
  if (!queued && !sent) return { error: 'Message not found' };
  // queued_messages.id and session_messages.id are separate sequences and can
  // collide. Prefer a still-queued row — that is the CreateAgentMessage follow-up
  // the orchestrator just received as queued_message_id.
  if (queued) return { queued, sent: null };
  return { queued: null, sent };
}

export async function stampNotifyParentAgent(
  db,
  { sessionId, agentId, messageId, parentAgentId, userId }
) {
  await assertNotifyParentAgent(db, {
    parentAgentId,
    observedAgentId: agentId,
    userId,
  });
  const resolved = await resolveEndOfMessageTurn(db, { sessionId, agentId, messageId });
  if (resolved.error) return resolved;
  if (resolved.queued) {
    await db('queued_messages')
      .where({ id: resolved.queued.id })
      .update({ notify_parent_agent_id: parentAgentId });
  }
  if (resolved.sent) {
    await db('session_messages')
      .where({ id: resolved.sent.id })
      .update({ notify_parent_agent_id: parentAgentId, notify_parent_delivered: false });
  }
  return resolved;
}

/**
 * True when the stamped message is no longer in-flight for this agent:
 * still queued → not finished; sent and the agent is still on that turn → not finished.
 * A disappeared queued row with no matching sent message counts as finished (cancelled).
 */
export async function isEndOfMessageTurnFinished(db, { sessionId, agentId, messageId }) {
  const resolved = await resolveEndOfMessageTurn(db, { sessionId, agentId, messageId });
  if (resolved.error) return true;
  if (resolved.queued) return false;
  const sent = resolved.sent;
  if (!sent) return true;
  const agent = await getAgentById(db, agentId);
  if (!agent) return true;
  const turnId = sent.turn_id;
  if (turnId == null) return true;
  const open = agent.status === 'running' || agent.status === 'approval';
  return !(open && Number(agent.active_turn_id) === Number(turnId));
}

/** Prefer the original queued id (scheduled → turn-queue) over the current row's id. */
export function originQueuedMessageIdForFlush(queued) {
  if (queued?.origin_queued_message_id != null) return queued.origin_queued_message_id;
  return queued?.id ?? null;
}

export function copyNotifyParentAgentId(row) {
  if (row?.notify_parent_agent_id == null) return {};
  return { notify_parent_agent_id: row.notify_parent_agent_id };
}

export function copyOriginQueuedMessageId(row) {
  if (row?.origin_queued_message_id == null) return {};
  return { origin_queued_message_id: row.origin_queued_message_id };
}

export function copyParentTurnId(row) {
  if (row?.parent_turn_id == null) return {};
  return { parent_turn_id: row.parent_turn_id };
}

export function sanitizeParentTurnId(data) {
  if (data?.parent_turn_id == null) return;
  const turnId = Number(data.parent_turn_id);
  if (Number.isInteger(turnId) && turnId > 0) {
    data.parent_turn_id = turnId;
  } else {
    delete data.parent_turn_id;
  }
}
