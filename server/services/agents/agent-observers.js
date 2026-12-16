import { BadRequest, NotFound } from 'feathers/errors';
import { USAGE_LIMIT_RESUME_PROMPT } from '../../lib/usage-limit.js';
import { agentFailureError, hydrateAgentFailureErrors } from '../agent-error-message.js';
import {
  getAgentById,
  listAgentsForSession,
  notifyAgentObserverRowChange,
  notifyParentAgentIds,
  SESSION_AGENT_TYPES,
} from '../agents-db.js';
import { buildUserTurnMessageJson } from '../feathers/message-create-fields.js';
import { subagentWorktreePayload } from '../subagent-worktree.js';

function normalizeListAgentTypes(raw) {
  if (raw == null) return [...SESSION_AGENT_TYPES];
  if (!Array.isArray(raw)) throw new BadRequest('agent_types must be an array');
  const allowed = new Set(SESSION_AGENT_TYPES);
  const types = [...new Set(raw.map((t) => String(t).trim()).filter(Boolean))];
  if (!types.length) throw new BadRequest('agent_types cannot be empty');
  for (const t of types) {
    if (!allowed.has(t)) {
      throw new BadRequest(`agent_types must be builder, reviewer, or subagent (got ${t})`);
    }
  }
  return types;
}

function mapListedAgentRow(row, watching) {
  const base = {
    agent_id: row.id,
    ref: row.ref,
    name: row.name,
    agent_type: row.agent_type,
    is_primary: Boolean(row.is_primary),
    status: row.status,
    error_message: agentFailureError(row),
    agent_sdk: row.agent_sdk ?? null,
    model: row.model ?? null,
    agent_config_id: row.agent_config_id ?? null,
    parent_agent_id: row.parent_agent_id ?? null,
    parent_turn_id: row.parent_turn_id ?? null,
    active_turn_id: row.active_turn_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.agent_type === 'subagent') {
    return {
      ...base,
      notify_parent: watching.has(row.id),
      ...subagentWorktreePayload(row),
    };
  }
  if (row.agent_type === 'reviewer') {
    return { ...base, notify_parent: watching.has(row.id) };
  }
  return base;
}

export async function listAgents(service, data, params) {
  const sessionId = Number(data?.session_id);
  if (!Number.isFinite(sessionId)) throw new BadRequest('session_id is required');
  await service.app.service('sessions').get(sessionId, { user: params.user });
  const agentTypes = normalizeListAgentTypes(data?.agent_types);
  if (data?.status != null && data?.active_only === true) {
    throw new BadRequest('Pass status or active_only, not both');
  }
  const rows = await listAgentsForSession(service.app.get('db'), sessionId, {
    agent_types: agentTypes,
    status: data?.status,
    active_only: data?.active_only === true,
  });
  const watching = await notifyParentAgentIds(
    service.app.get('db'),
    rows.map((row) => row.id)
  );
  await hydrateAgentFailureErrors(service.app.get('db'), rows);
  return {
    session_id: sessionId,
    agents: rows.map((row) => mapListedAgentRow(row, watching)),
  };
}

/**
 * Agents this agent is subscribed to (`agent_observers.observer_agent_id`) on
 * non-archived sessions the caller can see, ordered active (`running`,
 * `approval`, or waiting for a usage-limit reset) first and terminal next.
 */
export async function listActiveWatches(service, data, params) {
  const observerAgentId = Number(data?.observer_agent_id);
  if (!Number.isFinite(observerAgentId)) throw new BadRequest('observer_agent_id is required');
  const db = service.app.get('db');
  const observer = await getAgentById(db, observerAgentId);
  if (!observer) throw new NotFound('Agent not found');
  await service.app.service('sessions').get(observer.session_id, { user: params.user });

  const userId = params.user?.id;
  const resumeMessageJson = buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT);
  const pendingResumes = db('queued_messages')
    .where({ kind: 'scheduled', message_json: resumeMessageJson })
    .whereNotNull('agent_id')
    .groupBy('agent_id')
    .select('agent_id')
    .min('send_at as usage_limit_resume_at')
    .as('qm');

  const rows = await db('agent_observers as ao')
    .join('agents as observed', 'observed.id', 'ao.agent_id')
    .join('sessions as s', 's.id', 'observed.session_id')
    .leftJoin(pendingResumes, 'qm.agent_id', 'observed.id')
    .where('ao.observer_agent_id', observerAgentId)
    .whereNull('s.archived_at')
    .where(function accessibleSession() {
      this.where('s.user_id', userId).orWhere('s.is_shared', 1);
    })
    .select(
      'observed.id as agent_id',
      'observed.ref as ref',
      'observed.name as name',
      'observed.agent_type as agent_type',
      'observed.is_primary as is_primary',
      'observed.status as status',
      'qm.usage_limit_resume_at as usage_limit_resume_at',
      's.id as session_id',
      's.label as session_label',
      's.is_global as is_global',
      's.repo_id as repo_id'
    )
    .orderByRaw(
      "CASE WHEN observed.status IN ('running', 'approval') OR qm.usage_limit_resume_at IS NOT NULL THEN 0 ELSE 1 END ASC"
    )
    .orderBy('s.label', 'asc')
    .orderBy('observed.ref', 'asc');

  return {
    observer_agent_id: observerAgentId,
    watches: rows.map((row) => ({
      agent_id: row.agent_id,
      ref: row.ref,
      name: row.name,
      agent_type: row.agent_type,
      is_primary: Boolean(row.is_primary),
      status: row.status,
      usage_limit_resume_at: row.usage_limit_resume_at ?? null,
      session_id: row.session_id,
      session_label: row.session_label ?? null,
      is_global: Boolean(row.is_global),
      repo_id: row.repo_id ?? null,
    })),
  };
}

/** Remove an `agent_observers` subscription for an owned observer session. */
export async function unwatch(service, data, params) {
  const observerAgentId = Number(data?.observer_agent_id);
  const agentId = Number(data?.agent_id);
  if (!Number.isFinite(observerAgentId)) throw new BadRequest('observer_agent_id is required');
  if (!Number.isFinite(agentId)) throw new BadRequest('agent_id is required');

  const db = service.app.get('db');
  const observer = await getAgentById(db, observerAgentId);
  if (!observer) throw new NotFound('Agent not found');
  const observerSession = await service.app
    .service('sessions')
    .get(observer.session_id, { user: params.user });
  if (String(observerSession.user_id) !== String(params.user?.id)) {
    throw new NotFound('Session not found');
  }

  const removedRows = await db('agent_observers')
    .where({ agent_id: agentId, observer_agent_id: observerAgentId })
    .select('id', 'agent_id', 'observer_agent_id');
  if (removedRows.length) {
    await db('agent_observers')
      .whereIn(
        'id',
        removedRows.map((row) => row.id)
      )
      .delete();
    for (const row of removedRows) {
      notifyAgentObserverRowChange({
        event: 'removed',
        id: row.id,
        agent_id: row.agent_id,
        observer_agent_id: row.observer_agent_id,
      });
    }
  }

  return { ok: true, removed: removedRows.length };
}
