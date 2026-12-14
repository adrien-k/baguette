import { BadRequest } from 'feathers/errors';
import {
  CARRIED_ASSISTANT_SUBTYPE,
  carriedAssistantMessagePayload,
} from '../../shared/context-cleared.js';
import { buildLoopUserMessagePayload } from '../../shared/loop-user-message.js';

/**
 * Latest assistant row from the last loop run for this agent, used as the only
 * prior context after a clear. Falls back to the latest assistant row when the
 * session has not had a loop run yet (e.g. a loop created from an existing session).
 * @param {import('knex').Knex} db
 */
export async function findLastAssistantMessage(db, { sessionId, agentId }) {
  const lastLoopUser = await db('session_messages')
    .where({ session_id: sessionId, agent_id: agentId, type: 'user', subtype: 'loop' })
    .orderBy('id', 'desc')
    .first();

  if (!lastLoopUser) {
    const row = await db('session_messages')
      .where({ session_id: sessionId, agent_id: agentId, type: 'assistant' })
      .orderBy('id', 'desc')
      .first();
    return row ?? null;
  }

  const baseQuery = db('session_messages').where({
    session_id: sessionId,
    agent_id: agentId,
    type: 'assistant',
  });

  if (lastLoopUser.turn_id != null) {
    const row = await baseQuery
      .where({ turn_id: lastLoopUser.turn_id })
      .orderBy('id', 'desc')
      .first();
    return row ?? null;
  }

  const nextUser = await db('session_messages')
    .where({ session_id: sessionId, agent_id: agentId, type: 'user' })
    .where('id', '>', lastLoopUser.id)
    .orderBy('id', 'asc')
    .first();

  let rangeQuery = baseQuery.where('id', '>', lastLoopUser.id);
  if (nextUser) {
    rangeQuery = rangeQuery.where('id', '<', nextUser.id);
  }
  const row = await rangeQuery.orderBy('id', 'desc').first();
  return row ?? null;
}

/**
 * Clear the tied agent's SDK session, then post a placeholder for the last assistant
 * message (when there is one) and the loop prompt that starts the next turn.
 */
export async function postLastMessageLimitedLoopTurn(
  app,
  {
    agentService,
    builder,
    sessionId,
    prompt,
    title,
    identity,
    userParams,
    userId,
    includeLastMessage = true,
  }
) {
  if (typeof agentService.clearContext !== 'function') {
    throw new BadRequest('This agent SDK cannot clear context');
  }
  await agentService.clearContext({ agentId: builder.id, userId });

  const last = includeLastMessage
    ? await findLastAssistantMessage(app.get('db'), {
        sessionId,
        agentId: builder.id,
      })
    : null;
  if (last?.id != null) {
    await app.service('messages').create(
      {
        session_id: sessionId,
        type: 'system',
        subtype: CARRIED_ASSISTANT_SUBTYPE,
        message_json: JSON.stringify(carriedAssistantMessagePayload(last.id)),
        ...identity,
      },
      userParams
    );
  }

  const payload = buildLoopUserMessagePayload(prompt, {
    title,
    carriedMessageId: last?.id ?? null,
  });
  await app.service('messages').create(
    {
      session_id: sessionId,
      type: 'user',
      subtype: 'loop',
      message_json: JSON.stringify(payload),
      ...identity,
    },
    userParams
  );
}
