import { BadRequest } from 'feathers/errors';
import {
  CARRIED_ASSISTANT_SUBTYPE,
  carriedAssistantMessagePayload,
} from '../../shared/context-cleared.js';
import { buildLoopUserMessagePayload } from '../../shared/loop-user-message.js';

/**
 * Latest assistant row for this agent, used as the only prior context after a clear.
 * @param {import('knex').Knex} db
 */
export async function findLastAssistantMessage(db, { sessionId, agentId }) {
  const row = await db('session_messages')
    .where({ session_id: sessionId, agent_id: agentId, type: 'assistant' })
    .orderBy('id', 'desc')
    .first();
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
