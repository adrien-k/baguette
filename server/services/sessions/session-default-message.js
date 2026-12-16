import { BadRequest } from 'feathers/errors';

import { getPrimaryBuilderAgent } from '../agents-db.js';

import {
  buildAskUserAnswerMessageJson,
  buildPlanProceedMessageJson,
  buildUserTurnMessageJson,
  sessionMessageIdentity,
} from '../feathers/message-create-fields.js';

/**
 * Create a user message targeting a session agent (id, config, model, params).
 * Defaults to the primary builder. Pass `agent_id` for replies to that agent
 * (AskUserQuestions / plan buttons) so extra builders get the follow-up turn.
 * Does not use the chat composer’s selected agent.
 */
export async function createDefaultBuilderMessage(service, data, params) {
  const session = params.resolvedSession;
  const db = service.app.get('db');
  const builder =
    data.agent_id != null
      ? await db('agents').where({ id: data.agent_id, session_id: session.id }).first()
      : await getPrimaryBuilderAgent(db, session.id);
  if (!builder) throw new BadRequest('Agent not found');

  let messageJson = buildUserTurnMessageJson(data.content);
  if (data.subtype === 'ask_user_answer') {
    messageJson = buildAskUserAnswerMessageJson(data.content, data.answers ?? []);
  } else if (data.subtype === 'plan_proceed') {
    messageJson = buildPlanProceedMessageJson(data.content);
  }

  const payload = {
    session_id: session.id,
    type: 'user',
    message_json: messageJson,
    ...sessionMessageIdentity(builder),
  };
  if (data.subtype) payload.subtype = data.subtype;
  if (data.force) payload.force = true;

  return service.app.service('messages').create(payload, {
    user: params.user,
    provider: params.provider,
  });
}
