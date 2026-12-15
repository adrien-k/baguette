import { BadRequest } from 'feathers/errors';
import { resolveTurnModel } from '../../../shared/turn-model.js';
import { loadOwnedAgentConfig } from '../agent-config-resolver.js';
import { getPrimaryBuilderAgent } from '../agents-db.js';
import { getSdkPlugin } from '../../agent-sdks/registry.js';
import { assertNotifyParentAgent, sanitizeParentTurnId } from '../message-notify-parent.js';

/** Row column value for an agent config id: integer, or null. */
function coerceAgentConfigId(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function agentSdkForAgent(agent) {
  return agent.agent_sdk || 'claude';
}

/**
 * Standard user turn payload stored in `message_json` (composer / plan buttons). `meta` adds
 * top-level fields that tell the UI where the message came from (e.g. Slack).
 */
export function buildUserTurnMessageJson(content, meta = {}) {
  return JSON.stringify({
    type: 'user',
    ...meta,
    message: { role: 'user', content: String(content) },
  });
}

/** AskUserQuestions reply payload (inline answers UI). */
export function buildAskUserAnswerMessageJson(content, answers = []) {
  return JSON.stringify({
    type: 'user',
    subtype: 'ask_user_answer',
    content: String(content),
    answers,
  });
}

/** "Run the plan" reply after an interactive CreatePlan / EditPlan. */
export function buildPlanProceedMessageJson(content) {
  return JSON.stringify({
    type: 'user',
    subtype: 'plan_proceed',
    content: String(content),
    message: { role: 'user', content: String(content) },
  });
}

/** GitPush approval resolution posted back to the agent (server-initiated). */
export function buildGitPushOutcomeMessageJson(content, outcomeFields = {}) {
  return JSON.stringify({
    type: 'user',
    subtype: 'git_push_outcome',
    content: String(content),
    ...outcomeFields,
    message: { role: 'user', content: String(content) },
  });
}

/** CreateSession approval resolution posted back to the agent (server-initiated). */
export function buildCreateSessionOutcomeMessageJson(content, outcomeFields = {}) {
  return JSON.stringify({
    type: 'user',
    subtype: 'create_session_outcome',
    content: String(content),
    ...outcomeFields,
    message: { role: 'user', content: String(content) },
  });
}

/** RequestMcpServer approval resolution posted back to the agent (server-initiated). */
export function buildRequestMcpServerOutcomeMessageJson(content, outcomeFields = {}) {
  return JSON.stringify({
    type: 'user',
    subtype: 'request_mcp_server_outcome',
    content: String(content),
    ...outcomeFields,
    message: { role: 'user', content: String(content) },
  });
}

/**
 * Resolve `agent_id` for a session message create; defaults to the primary builder.
 * @param {import('knex').Knex} db
 * @param {number} sessionId
 * @param {number | null | undefined} agentId
 */
async function resolveMessageAgentIdForSession(db, sessionId, agentId) {
  if (agentId != null) {
    const agent = await db('agents').where({ id: agentId, session_id: sessionId }).first();
    if (!agent) throw new BadRequest('Agent not found');
    return agent.id;
  }
  const primary = await getPrimaryBuilderAgent(db, sessionId);
  if (!primary) throw new BadRequest('Agent not found');
  return primary.id;
}

/**
 * Required identity columns for session_messages / queued_messages rows.
 * `agent` must be an `agents` table row.
 */
export function sessionMessageIdentity(agent, overrides = {}) {
  if (!agent?.id) throw new BadRequest('Agent not found');
  const { model, modelParams } = resolveTurnModel(overrides, agent);
  const agent_sdk =
    overrides.agent_sdk != null && String(overrides.agent_sdk).trim() !== ''
      ? String(overrides.agent_sdk).trim()
      : agentSdkForAgent(agent);
  if (!model) throw new BadRequest('model is required');
  const row = { agent_id: agent.id, agent_sdk, model };
  if (modelParams != null && getSdkPlugin(agent_sdk)?.supportsModelParams === true) {
    row.model_params = modelParams;
  }
  row.agent_config_id =
    coerceAgentConfigId(overrides.agent_config_id) ?? coerceAgentConfigId(agent.agent_config_id);
  return row;
}

function assertIdentityFields(data) {
  const missing = [];
  if (!data.agent_sdk || String(data.agent_sdk).trim() === '') missing.push('agent_sdk');
  if (data.model == null || String(data.model).trim() === '') missing.push('model');
  if (data.agent_id == null) missing.push('agent_id');
  if (missing.length) {
    throw new BadRequest(`Missing required message fields: ${missing.join(', ')}`);
  }
}

function applyAgentIdentity(data, agent) {
  const identity = sessionMessageIdentity(agent);
  data.agent_id = identity.agent_id;
  data.agent_sdk = identity.agent_sdk;
  data.model = identity.model;
  if (identity.model_params !== undefined) data.model_params = identity.model_params;
  else delete data.model_params;
  data.agent_config_id = identity.agent_config_id;
}

/** Validate agent_sdk, model, and agent_id on messages.create. */
export async function requireMessageIdentity(context) {
  const data = context.data;
  if (!data?.session_id) throw new BadRequest('session_id is required');

  const db = context.app.get('db');
  data.agent_id = await resolveMessageAgentIdForSession(db, data.session_id, data.agent_id);
  delete data.agent_type;

  const agent = await db('agents').where({ id: data.agent_id }).first();
  if (!agent) throw new BadRequest('Agent not found');

  const userId = context.params.user?.id;
  const session = await db('sessions').where({ id: data.session_id }).first();
  const isOwner = session != null && userId != null && String(session.user_id) === String(userId);
  const collaboratorWrite = Boolean(context.params.provider) && !isOwner;

  if (collaboratorWrite) {
    applyAgentIdentity(data, agent);
  }

  if (context.params.provider && !context.params._allowNotifyParentAgent) {
    delete data.notify_parent_agent_id;
    delete data.parent_turn_id;
  } else {
    if (data.notify_parent_agent_id != null && userId) {
      await assertNotifyParentAgent(db, {
        parentAgentId: data.notify_parent_agent_id,
        observedAgentId: data.agent_id,
        userId,
      });
    }
    sanitizeParentTurnId(data);
  }
  if (context.params.provider && !context.params._allowOriginQueuedMessage) {
    delete data.origin_queued_message_id;
  }

  assertIdentityFields(data);

  if (data.type === 'user' && userId) {
    data.author_user_id = userId;
  } else {
    delete data.author_user_id;
  }

  if (collaboratorWrite) return context;

  if (data.agent_config_id != null && data.agent_config_id !== '') {
    const configId = coerceAgentConfigId(data.agent_config_id);
    if (configId == null) {
      data.agent_config_id = null;
    } else {
      const agentConfigId = coerceAgentConfigId(agent.agent_config_id);
      if (agentConfigId !== configId) {
        await loadOwnedAgentConfig(db, configId, userId);
      }
      data.agent_config_id = configId;
    }
  }
  return context;
}

/** Validate agent_sdk, model, and agent_id on queued-messages.create / schedule. */
export async function requireQueuedMessageIdentity(context) {
  if (context.method !== 'create' && context.method !== 'schedule') return context;
  const data = context.data;
  if (!data?.session_id) throw new BadRequest('session_id is required');
  const db = context.app.get('db');
  data.agent_id = await resolveMessageAgentIdForSession(db, data.session_id, data.agent_id);
  delete data.agent_type;

  const userId = context.params.user?.id;
  if (context.params.provider && !context.params._allowNotifyParentAgent) {
    delete data.notify_parent_agent_id;
    delete data.parent_turn_id;
  } else {
    if (data.notify_parent_agent_id != null && userId) {
      await assertNotifyParentAgent(db, {
        parentAgentId: data.notify_parent_agent_id,
        observedAgentId: data.agent_id,
        userId,
      });
    }
    sanitizeParentTurnId(data);
  }
  if (context.params.provider && !context.params._allowOriginQueuedMessage) {
    delete data.origin_queued_message_id;
  }

  assertIdentityFields(data);
  return context;
}
