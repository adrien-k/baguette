import { BadRequest } from 'feathers/errors';

import logger from '../../logger.js';

import { sessionMcpServersColumn } from '../mcp-server-snapshot.js';

import { getAgentServiceForSession } from '../agent-session-routing.js';

import { loadOwnedAgentConfig } from '../agent-config-resolver.js';

import { stringifyModelParamsForStorage } from '../../../shared/agent-session-defaults.js';

import {
  getPrimaryBuilderAgent,
  listAgentsForSessions,
  listAgentCostsForSessions,
  getReviewerAgent,
  insertPrimaryBuilderAgent,
  ensureReviewerAgentRow,
} from '../agents-db.js';
import { patchAgentInternal } from '../feathers/agents.service.js';

import { storedSessionIdColumns } from '../../agent-sdks/registry.js';

import { serializeAutoLoadSkillLabels } from '../skill-resolution.js';

export async function syncSessionSettingsAfterPatch(context) {
  if (context.id != null && context.result?.agent_sdk) {
    try {
      const agent = await getAgentServiceForSession(context.app, context.result);
      if (typeof agent.syncSessionSettingsFromPatch === 'function') {
        await agent.syncSessionSettingsFromPatch(context.id, context.result);
      }
    } catch (err) {
      logger.warn(
        { sessionId: context.id, err: err.message },
        'syncSessionSettingsAfterPatch: agent service unavailable'
      );
    }
  }
  return context;
}

export function extractInitialFiles(context) {
  const files = context.data.initial_files;
  if (files) {
    context.params.initialFiles = files;
    delete context.data.initial_files;
  }
  return context;
}

export function serializePlugins(context) {
  const plugins = context.data.plugins;
  if (Array.isArray(plugins)) {
    context.data.plugins = JSON.stringify(plugins);
  } else if (plugins == null) {
    delete context.data.plugins;
  }
  return context;
}

export function serializeAutoLoadSkills(context) {
  const { auto_load_skills: labels } = context.data;
  if (labels === null) {
    context.data.auto_load_skills = null;
    return context;
  }
  if (labels === undefined) {
    delete context.data.auto_load_skills;
    return context;
  }
  if (!Array.isArray(labels)) {
    throw new BadRequest('auto_load_skills must be an array of skill labels');
  }
  context.data.auto_load_skills = serializeAutoLoadSkillLabels(labels);
  return context;
}

export async function snapshotMcpServers(context) {
  const userId = context.params.user?.id ?? context.data.user_id;
  const db = context.app.get('db');
  if (context.method === 'patch') {
    if (context.data.mcp_servers === undefined) return context;
    const existing = await db('sessions').where({ id: context.id }).first();
    context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
      override: context.data.mcp_servers,
      existing: existing?.mcp_servers,
    });
    return context;
  }
  const requestedLock = context.data.mcp_servers_locked === true;
  delete context.data.mcp_servers_locked;
  context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
    override: context.data.mcp_servers,
    locked: requestedLock && !context.params.provider,
  });
  return context;
}

export function normalizeModelFields(context) {
  for (const key of ['model_params', 'review_model_params']) {
    if (context.data[key] !== undefined) {
      context.data[key] = stringifyModelParamsForStorage(context.data[key]);
    }
  }
  const { model } = context.data;
  if (!model) return context;
  // Handle legacy JSON-encoded cursor model field: {"id": "...", "params": [...]}
  try {
    const parsed = JSON.parse(model);
    if (parsed?.id) {
      context.data.model = parsed.id;
      if (parsed.params?.length) {
        context.data.model_params = stringifyModelParamsForStorage(parsed.params);
      }
    }
  } catch {
    /* plain string, no-op */
  }
  return context;
}

function builderAgentSessionFields() {
  return ['agent_config_id', 'agent_sdk', 'model', 'model_params', ...storedSessionIdColumns()];
}

const REVIEWER_AGENT_SESSION_FIELDS = [
  'review_agent_config_id',
  'review_agent_sdk',
  'review_model',
  'review_model_params',
];

const REVIEW_SESSION_FIELD_TO_AGENT = {
  review_agent_config_id: 'agent_config_id',
  review_agent_sdk: 'agent_sdk',
  review_model: 'model',
  review_model_params: 'model_params',
};

export async function stashBuilderAgentFieldsOnCreate(context) {
  const builderStash = {};
  for (const key of builderAgentSessionFields()) {
    if (context.data[key] !== undefined) {
      builderStash[key] = context.data[key];
      delete context.data[key];
    }
  }
  context.params.primaryBuilderFields = builderStash;

  for (const key of REVIEWER_AGENT_SESSION_FIELDS) {
    delete context.data[key];
  }
  return context;
}

export async function insertPrimaryBuilderAfterCreate(context) {
  const session = context.result;
  if (!session?.id) return context;
  const db = context.app.get('db');
  const existing = await getPrimaryBuilderAgent(db, session.id);
  if (existing) return context;
  const fields = context.params.primaryBuilderFields ?? {};
  await insertPrimaryBuilderAgent(db, session.id, {
    agent_config_id: fields.agent_config_id ?? null,
    agent_sdk: fields.agent_sdk ?? null,
    model: fields.model ?? null,
    model_params: fields.model_params ?? null,
    status: 'stopped',
  });
  return context;
}

export async function mergeSessionAgentFields(context) {
  const result = context.result;
  if (!result) return context;

  let sessions;
  if (Array.isArray(result?.data)) {
    sessions = result.data;
  } else if (Array.isArray(result)) {
    sessions = result;
  } else {
    sessions = [result];
  }

  const ids = [...new Set(sessions.map((s) => s?.id).filter(Boolean))];
  if (!ids.length) return context;

  const db = context.app.get('db');
  const [agentsBySession, costsBySession] = await Promise.all([
    listAgentsForSessions(db, ids),
    listAgentCostsForSessions(db, ids),
  ]);

  const attach = (session) => {
    if (!session?.id) return session;
    const agentRows = agentsBySession.get(session.id) ?? [];
    const agentCosts = costsBySession.get(session.id) ?? new Map();
    const builder = agentRows.find((a) => a.agent_type === 'builder' && Boolean(a.is_primary));
    const reviewer = agentRows.find((a) => a.agent_type === 'reviewer');
    const out = { ...session };
    // Sidebar agent tree: provider icon, model label, cost, nesting, relative time.
    out.agents = agentRows.map((a) => ({
      id: a.id,
      ref: a.ref,
      name: a.name,
      agent_type: a.agent_type,
      status: a.status,
      is_primary: a.is_primary,
      agent_config_id: a.agent_config_id,
      agent_sdk: a.agent_sdk,
      model: a.model,
      cost_usd: agentCosts.get(a.id) ?? null,
      parent_agent_id: a.parent_agent_id,
      updated_at: a.updated_at,
    }));
    if (builder) {
      out.agent_config_id = builder.agent_config_id;
      out.agent_sdk = builder.agent_sdk;
      out.model = builder.model;
      out.model_params = builder.model_params;
      for (const col of storedSessionIdColumns()) {
        out[col] = builder[col] ?? null;
      }
      out.builder_agent_id = builder.id;
    }
    if (reviewer) {
      out.review_agent_config_id = reviewer.agent_config_id;
      out.review_agent_sdk = reviewer.agent_sdk;
      out.review_model = reviewer.model;
      out.review_model_params = reviewer.model_params;
      out.review_status = reviewer.status;
      out.reviewer_agent_id = reviewer.id;
    }
    return out;
  };

  if (Array.isArray(result?.data)) {
    context.result = { ...result, data: result.data.map(attach) };
  } else if (Array.isArray(result)) {
    context.result = result.map(attach);
  } else {
    context.result = attach(result);
  }
  return context;
}

export async function redirectAgentFieldsOnSessionPatch(context) {
  if (context.method !== 'patch' || context.id == null || !context.data) return context;
  const userId = context.params.user?.id;
  if (!userId) return context;
  const db = context.app.get('db');
  const sessionId = context.id;
  const builderPatch = {};
  for (const key of builderAgentSessionFields()) {
    if (context.data[key] !== undefined) {
      builderPatch[key] = context.data[key];
      delete context.data[key];
    }
  }
  const reviewerPatch = {};
  for (const key of REVIEWER_AGENT_SESSION_FIELDS) {
    if (context.data[key] !== undefined) {
      reviewerPatch[REVIEW_SESSION_FIELD_TO_AGENT[key]] = context.data[key];
      delete context.data[key];
    }
  }
  if (Object.keys(builderPatch).length) {
    const builder = await getPrimaryBuilderAgent(db, sessionId);
    if (builder) {
      if (builderPatch.agent_config_id != null && builderPatch.agent_config_id !== '') {
        const config = await loadOwnedAgentConfig(db, Number(builderPatch.agent_config_id), userId);
        builderPatch.agent_sdk = config.sdk;
      }
      const prevSdk = builder.agent_sdk || 'claude';
      const nextSdk = builderPatch.agent_sdk ?? prevSdk;
      if (nextSdk !== prevSdk) {
        for (const col of storedSessionIdColumns()) {
          builderPatch[col] = null;
        }
      }
      await patchAgentInternal(context.app, builder.id, builderPatch, userId);
    }
  }
  if (Object.keys(reviewerPatch).length) {
    let reviewer = await getReviewerAgent(db, sessionId);
    if (!reviewer) {
      const builder = await getPrimaryBuilderAgent(db, sessionId);
      reviewer = await ensureReviewerAgentRow(db, sessionId, {
        agent_config_id: builder?.agent_config_id ?? null,
        agent_sdk: builder?.agent_sdk ?? null,
        model: builder?.model ?? null,
        model_params: builder?.model_params ?? null,
      });
    }
    if (reviewerPatch.agent_config_id != null && reviewerPatch.agent_config_id !== '') {
      const config = await loadOwnedAgentConfig(db, Number(reviewerPatch.agent_config_id), userId);
      reviewerPatch.agent_sdk = config.sdk;
    }
    await patchAgentInternal(context.app, reviewer.id, reviewerPatch, userId);
  }
  const redirectedAgentOnly =
    (Object.keys(builderPatch).length > 0 || Object.keys(reviewerPatch).length > 0) &&
    Object.keys(context.data).length === 0;
  if (redirectedAgentOnly) {
    context.result = await context.service.get(sessionId, context.params);
  }
  return context;
}
