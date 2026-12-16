import { KnexService } from '@feathersjs/knex';
import { BadRequest, NotFound } from 'feathers/errors';
import { stringifyModelParamsForStorage } from '../../../shared/agent-session-defaults.js';
import { CONTEXT_CLEARED_STATUS } from '../../../shared/context-cleared.js';
import { storedSessionIdColumns } from '../../agent-sdks/registry.js';
import logger from '../../logger.js';
import { loadOwnedAgentConfig } from '../agent-config-resolver.js';
import { getAgentServiceForAgent } from '../agent-session-routing.js';
import { notifyAgentStopped, setAgentTurnTerminal } from '../agent-turn-patch.js';
import {
  builderChatActiveKey,
  getAgentById,
  listActiveChildAgents,
  parentIdsUntilOrigin,
} from '../agents-db.js';
import { resolveSecondaryBuilderName } from '../agents/agent-naming.js';
import {
  listActiveWatches as runListActiveWatches,
  listAgents as runListAgents,
  unwatch as runUnwatch,
} from '../agents/agent-observers.js';
import {
  afterReviewerCreate as runAfterReviewerCreate,
  continueReview as runContinueReview,
  startReview as runStartReview,
  stashReviewerCreateExtras,
} from '../agents/review-orchestration.js';
import {
  awaitAgent as runAwaitAgent,
  prepareSubagentCreateData,
  startSubagent as runStartSubagent,
  teardownIsolatedWorktreeOnRemove,
} from '../agents/subagent-lifecycle.js';
import { dispatchReviewerAfterCreate } from '../reviewer-turn-prime.js';
import { getReviewAgentTurn, reviewTurnKey } from '../review-agent-turn.js';
import { nextSessionItemRef } from '../session-item-ref.js';
import { sessionMessageIdentity } from './message-create-fields.js';
import { createRequireOwnSessionForWrite } from './shared-access.js';
import { only, requireUser, scopeBySessionUser } from './hooks.js';

function isAgentsRefUniqueViolation(err) {
  const msg = String(err?.message ?? '');
  return (
    msg.includes('agents_session_id_ref_idx') || msg.includes('UNIQUE constraint failed: agents')
  );
}

class AgentsService extends KnexService {
  setup(app) {
    this.app = app;
  }

  async create(data, params) {
    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const payload = attempt === 0 ? data : { ...data, ref: undefined };
        return await super.create(payload, params);
      } catch (err) {
        if (attempt < maxAttempts - 1 && isAgentsRefUniqueViolation(err)) {
          continue;
        }
        throw err;
      }
    }
    throw new BadRequest('Failed to allocate agent ref');
  }

  async stop(data, params) {
    const agentId = Number(data?.agent_id);
    if (!Number.isFinite(agentId)) throw new BadRequest('agent_id is required');
    const agent = await this.get(agentId, { user: params.user });
    await this._stopActiveChildAgents(agent, params, { originAgentId: agent.id });
    await this._stopSingleAgent(agent, params);
    return { ok: true, agent_id: agent.id };
  }

  /** Promote a secondary builder to primary (demotes the current primary). */
  async setPrimary(data, params) {
    const agentId = Number(data?.agent_id);
    if (!Number.isFinite(agentId)) throw new BadRequest('agent_id is required');
    const userId = params.user?.id;
    if (!userId) throw new BadRequest('Not authenticated');

    const agent = await this.get(agentId, { user: params.user });
    if (agent.agent_type !== 'builder') {
      throw new BadRequest('Only builders can be made primary');
    }
    if (Number(agent.is_primary) === 1) {
      return { ok: true, agent_id: agent.id, previous_primary_id: agent.id };
    }

    const busy = (row) =>
      row &&
      (row.status === 'running' || row.status === 'approval' || row.status === 'provisioning');
    if (busy(agent)) {
      throw new BadRequest('Stop this builder before making it primary');
    }

    const db = this.app.get('db');
    const sessionId = agent.session_id;
    const currentPrimary = await db('agents')
      .where({ session_id: sessionId, is_primary: 1 })
      .first();
    if (busy(currentPrimary)) {
      throw new BadRequest('Stop the current primary builder before switching');
    }

    const now = new Date().toISOString();
    await db.transaction(async (trx) => {
      if (currentPrimary) {
        await trx('agents')
          .where({ id: currentPrimary.id })
          .update({ is_primary: 0, updated_at: now });
      }
      await trx('agents').where({ id: agentId }).update({ is_primary: 1, updated_at: now });
    });

    if (currentPrimary) {
      await patchAgentInternal(
        this.app,
        currentPrimary.id,
        { is_primary: 0, updated_at: now },
        userId
      );
    }
    const promoted = await patchAgentInternal(
      this.app,
      agentId,
      { is_primary: 1, updated_at: now },
      userId
    );

    return {
      ok: true,
      agent_id: promoted.id,
      previous_primary_id: currentPrimary?.id ?? null,
    };
  }

  async _stopActiveChildAgents(agent, params, { originAgentId }) {
    const db = this.app.get('db');
    const children = await listActiveChildAgents(db, agent.id);
    for (const child of children) {
      await this._stopActiveChildAgents(child, params, { originAgentId });
      const excludeObserverAgentIds = await parentIdsUntilOrigin(db, child.id, originAgentId);
      await this._stopSingleAgent(child, params, { excludeObserverAgentIds });
    }
  }

  async _stopSingleAgent(agent, params, { excludeObserverAgentIds } = {}) {
    const wasActive = agent.status === 'running' || agent.status === 'approval';
    const session = await this.app.service('sessions').get(agent.session_id, { user: params.user });
    const reviewTurn = getReviewAgentTurn(this.app);
    if (agent.agent_type === 'reviewer') {
      await reviewTurn.stopReviewerAgent(session, agent);
    } else if (agent.agent_type === 'builder' || agent.agent_type === 'subagent') {
      const agentService = await getAgentServiceForAgent(this.app, agent);
      const activeKey = builderChatActiveKey(agent);
      if (typeof agentService.stopTurn === 'function') {
        await agentService.stopTurn(activeKey);
      } else if (typeof agentService.stopSession === 'function') {
        await agentService.stopSession(activeKey);
      }
      await setAgentTurnTerminal(this.app, agent, session.user_id, 'stopped');
    } else {
      throw new BadRequest('Cannot stop this agent');
    }
    if (wasActive) {
      await notifyAgentStopped(this.app, agent, session.user_id, { excludeObserverAgentIds });
    }
  }

  async startSubagent(data, params) {
    return runStartSubagent(this, data, params);
  }

  async awaitAgent(data, params) {
    return runAwaitAgent(this, data, params);
  }

  async listAgents(data, params) {
    return runListAgents(this, data, params);
  }

  async listActiveWatches(data, params) {
    return runListActiveWatches(this, data, params);
  }

  async unwatch(data, params) {
    return runUnwatch(this, data, params);
  }

  async startReview(data, params) {
    return runStartReview(this, data, params);
  }

  async continueReview(data, params) {
    return runContinueReview(this, data, params);
  }
}

const EXTERNAL_PATCH_FIELDS = [
  'name',
  'agent_config_id',
  'model',
  'model_params',
  'initial_prompt',
];

/** Bump `updated_at` on every non-empty agent patch (sidebar "last activity" label). */
function touchUpdatedAt(context) {
  if (!context.data || Object.keys(context.data).length === 0) return context;
  context.data.updated_at = new Date().toISOString();
  return context;
}

const CREATE_FIELDS = [
  'session_id',
  'agent_type',
  'agent_config_id',
  'model',
  'model_params',
  'initial_prompt',
  'name',
  'parent_agent_id',
  'parent_turn_id',
  // Naming-only hint for secondary builders; consumed by resolveSecondaryBuilderName.
  'naming_prompt',
];

async function normalizeModelParams(context) {
  if (context.data?.model_params !== undefined) {
    context.data.model_params = stringifyModelParamsForStorage(context.data.model_params);
  }
  return context;
}

async function resolveSdkOnConfigChange(context) {
  if (!context.data?.agent_config_id || !context.params.user?.id) return context;
  const config = await loadOwnedAgentConfig(
    context.app.get('db'),
    Number(context.data.agent_config_id),
    context.params.user.id
  );
  context.data.agent_sdk = config.sdk;
  return context;
}

/**
 * When an agent switches SDKs, clear any stored SDK session IDs and—if the agent
 * already has prior user/assistant messages—flag the next turn to inject a hidden
 * context-wiped hint and post a chat status line.
 */
async function markSdkChangedHint(context) {
  if (context.id == null || context.data?.agent_sdk === undefined) return context;
  const nextSdk = context.data.agent_sdk;
  if (!nextSdk) return context;
  const db = context.app.get('db');
  const existing = await getAgentById(db, context.id);
  if (!existing?.agent_sdk || String(existing.agent_sdk) === String(nextSdk)) {
    return context;
  }
  for (const col of storedSessionIdColumns()) {
    context.data[col] = null;
  }
  const hasPriorMessages = await db('session_messages')
    .where({ session_id: existing.session_id, agent_id: existing.id })
    .whereIn('type', ['user', 'assistant'])
    .first();
  if (hasPriorMessages) {
    context.data.sdk_context_wiped_hint = 1;
    context.params._sdkContextWiped = true;
  }
  return context;
}

/** Visible chat line when switching SDK discards the provider conversation. */
async function postSdkSwitchContextCleared(context) {
  if (!context.params?._sdkContextWiped) return context;
  const agent = context.result;
  const userId = context.params.user?.id;
  if (!agent?.id || !agent.session_id || !userId) return context;
  try {
    await context.app.service('messages').create(
      {
        session_id: agent.session_id,
        type: 'system',
        subtype: 'status',
        message_json: JSON.stringify({
          type: 'system',
          subtype: 'status',
          status: CONTEXT_CLEARED_STATUS,
        }),
        ...sessionMessageIdentity(agent, { agent_sdk: agent.agent_sdk }),
      },
      { provider: undefined, user: { id: userId } }
    );
  } catch (err) {
    logger.warn(
      { err: err?.message, agentId: agent.id },
      'Failed to post context-cleared status after SDK switch'
    );
  }
  return context;
}

async function pickCreateFields(context) {
  if (!context.params?.provider) return context;
  const picked = {};
  for (const key of CREATE_FIELDS) {
    if (context.data[key] !== undefined) picked[key] = context.data[key];
  }
  context.data = picked;
  return context;
}

async function allocateAgentRef(context) {
  if (context.method !== 'create' || context.data?.ref != null) return context;
  const sessionId = context.data?.session_id;
  if (!sessionId) return context;
  context.data.ref = await nextSessionItemRef(context.app.get('db'), 'agents', sessionId);
  return context;
}

/** Extra builders default to the primary builder's config, model, and params. */
async function inheritPrimaryBuilderDefaults(context) {
  const agentType = context.data?.agent_type;
  if (context.method !== 'create' || (agentType !== 'builder' && agentType !== 'subagent')) {
    return context;
  }
  const sessionId = context.data?.session_id;
  if (!sessionId) return context;
  const db = context.app.get('db');
  const primary = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
  if (!primary) return context;
  if (context.data.agent_config_id == null) {
    context.data.agent_config_id = primary.agent_config_id;
  }
  if (context.data.model == null || String(context.data.model).trim() === '') {
    context.data.model = primary.model;
  }
  if (context.data.model_params === undefined) {
    context.data.model_params = primary.model_params;
  }
  return context;
}

async function validateCreate(context) {
  const { session_id, agent_type, agent_config_id, model } = context.data;
  if (!session_id || !agent_type || agent_config_id == null) {
    throw new BadRequest('session_id, agent_type, and agent_config_id are required');
  }
  if (agent_type !== 'builder' && agent_type !== 'reviewer' && agent_type !== 'subagent') {
    throw new BadRequest('agent_type must be builder, reviewer, or subagent');
  }
  if (agent_type === 'reviewer' && (model == null || String(model).trim() === '')) {
    throw new BadRequest('model is required for reviewer');
  }
  const db = context.app.get('db');
  if (agent_type === 'subagent') {
    await prepareSubagentCreateData(db, context.data);
  } else {
    delete context.data.parent_agent_id;
    delete context.data.parent_turn_id;
    delete context.data.notify_parent;
  }
  if (agent_type === 'builder') {
    const existingPrimary = await db('agents').where({ session_id, is_primary: 1 }).first();
    // Secondary builders are named by resolveSecondaryBuilderName before this hook.
    context.data.is_primary = existingPrimary ? 0 : 1;
  }
  if (agent_type === 'reviewer') {
    const existing = await db('agents').where({ session_id, agent_type: 'reviewer' }).first();
    if (existing) throw new BadRequest('Session already has a reviewer');
  }
  const config = await loadOwnedAgentConfig(db, Number(agent_config_id), context.params.user.id);
  context.data.agent_sdk = config.sdk;
  if (!context.data.name) {
    if (agent_type === 'reviewer') {
      context.data.name = 'Reviewer';
    } else if (agent_type === 'subagent') {
      context.data.name = 'Subagent';
    } else {
      context.data.name = 'Builder';
    }
  }
  if (agent_type === 'reviewer') {
    context.data.is_primary = 0;
  }
  context.data.status = context.data.status ?? 'stopped';
  context.data.current_turn_id = 0;
  if (context.data.initial_prompt != null && typeof context.data.initial_prompt === 'string') {
    const trimmed = context.data.initial_prompt.trim();
    context.data.initial_prompt = trimmed || null;
  }
  return context;
}

async function afterReviewerCreate(context) {
  return runAfterReviewerCreate(context, dispatchReviewerAfterCreate);
}

async function stopReviewerBeforeRemove(app, row, user) {
  if (row.agent_type !== 'reviewer') return;
  if (row.status !== 'running' && row.status !== 'approval') return;
  const session = await app.service('sessions').get(row.session_id, { user });
  await getReviewAgentTurn(app).stopReviewerAgent(session, row);
}

/** External name changes are limited to builders (not reviewer or MCP subagent). */
async function restrictNamePatch(context) {
  if (!context.params?.provider) return context;
  if (context.data?.name === undefined) return context;
  const agent = await getAgentById(context.app.get('db'), context.id);
  if (!agent) throw new NotFound('Agent not found');
  if (agent.agent_type !== 'builder') {
    throw new BadRequest('Only builders can be renamed');
  }
  return context;
}

/**
 * Row id wins over a client `session_id` (patch/remove). `setPrimary({ agent_id })`
 * has neither `context.id` nor `data.session_id` — resolve from the agent row.
 * Preferring a caller-supplied `session_id` on setPrimary would let someone pass
 * their own session id and skip the check on another session's agent.
 */
function agentsWriteAgentId(context) {
  if (context.id != null) return context.id;
  if (context.method === 'setPrimary') return context.data?.agent_id ?? null;
  return null;
}

async function resolveAgentsWriteSessionId(context) {
  const agentId = agentsWriteAgentId(context);
  if (agentId == null) return context.data?.session_id;
  const agent = await getAgentById(context.app.get('db'), agentId);
  if (!agent) throw new NotFound('Agent not found');
  return agent.session_id;
}

/** Collaborators may stop a run; only the owner can create, reconfigure, delete, or promote agents. */
const requireOwnSessionForWrite = createRequireOwnSessionForWrite({
  resolveSessionId: resolveAgentsWriteSessionId,
});

async function beforeRemove(context) {
  const row = await context.service.get(context.id, { user: context.params.user });
  if (!row) throw new NotFound('Agent not found');
  if (row.is_primary) throw new BadRequest('Cannot remove the primary builder');
  await stopReviewerBeforeRemove(context.app, row, context.params.user);
  const fresh = await getAgentById(context.app.get('db'), row.id);
  if (fresh?.status === 'running' || fresh?.status === 'approval') {
    throw new BadRequest('Could not stop agent before removal');
  }
  await teardownIsolatedWorktreeOnRemove(context.app, row);
  if (row.agent_type === 'reviewer') {
    context.app.service('sessions').resetUsageTotals(reviewTurnKey(row.id));
  }
  const db = context.app.get('db');
  await db('session_messages').where({ agent_id: row.id }).delete();
  await db('queued_messages').where({ agent_id: row.id }).delete();
  await db('usage').where({ agent_id: row.id }).update({ agent_id: null });
  return context;
}

const agentsHooks = {
  before: {
    all: [requireUser, scopeBySessionUser],
    find: [],
    get: [],
    create: [
      requireOwnSessionForWrite,
      pickCreateFields,
      resolveSecondaryBuilderName,
      stashReviewerCreateExtras,
      allocateAgentRef,
      inheritPrimaryBuilderDefaults,
      validateCreate,
      normalizeModelParams,
      resolveSdkOnConfigChange,
    ],
    patch: [
      requireOwnSessionForWrite,
      only(EXTERNAL_PATCH_FIELDS),
      restrictNamePatch,
      normalizeModelParams,
      resolveSdkOnConfigChange,
      markSdkChangedHint,
      touchUpdatedAt,
    ],
    remove: [requireOwnSessionForWrite, beforeRemove],
    stop: [requireUser],
    setPrimary: [requireOwnSessionForWrite, only(['agent_id'])],
  },
  after: {
    create: [afterReviewerCreate],
    patch: [postSdkSwitchContextCleared],
  },
};

export function registerAgentsService(app, path = 'agents') {
  const options = {
    Model: app.get('db'),
    name: 'agents',
    id: 'id',
    paginate: { default: 50, max: 100 },
  };
  app.use(path, new AgentsService(options), {
    methods: [
      'find',
      'get',
      'create',
      'patch',
      'remove',
      'stop',
      'startSubagent',
      'awaitAgent',
      'listAgents',
      'listActiveWatches',
      'unwatch',
      'startReview',
      'continueReview',
      'setPrimary',
    ],
  });
  app.service(path).hooks(agentsHooks);
}

/** Internal patch (status, SDK ids, turn counters). */
export async function patchAgentInternal(app, agentId, data, userId) {
  return app.service('agents').patch(agentId, data, {
    provider: undefined,
    user: userId != null ? { id: userId } : undefined,
  });
}
