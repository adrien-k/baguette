import {
  isSessionAccessibleUnderRepoRestriction,
  resolveAllowedRepoIdsForSession,
} from './integration-repo-access.js';

export const SESSION_LIST_COLUMNS = [
  'id',
  'label',
  'status',
  'repo_id',
  'repo_full_name',
  'is_global',
  'integration_id',
  'is_shared',
  'user_id',
  'base_branch',
  'local_branch',
  'remote_branch',
  'loop_id',
  'pr_url',
  'pr_number',
  'created_at',
  'updated_at',
  'last_activity_at',
  'last_viewed_at',
  'archived_at',
];

async function resolveSessionAllowedRepoIds(app, callerSession, getAllowedRepoIds) {
  if (typeof getAllowedRepoIds === 'function') {
    return getAllowedRepoIds();
  }
  if (callerSession?.integration_id != null) {
    return resolveAllowedRepoIdsForSession(app?.get?.('db'), callerSession);
  }
  return null;
}

async function requireSession(
  app,
  sessionId,
  userId,
  callerSession = null,
  getAllowedRepoIds = null
) {
  try {
    const session = await app.service('sessions').get(sessionId, { user: { id: userId } });
    // `short_id` is internal (branch/worktree naming only) — never exposed to agents.
    if (!session) return null;
    const allowedRepoIds = await resolveSessionAllowedRepoIds(
      app,
      callerSession,
      getAllowedRepoIds
    );
    if (
      allowedRepoIds != null &&
      !isSessionAccessibleUnderRepoRestriction(allowedRepoIds, session, callerSession)
    ) {
      return null;
    }
    const { short_id: _shortId, ...rest } = session;
    return rest;
  } catch {
    return null;
  }
}

export async function resolveOwnedSession(
  app,
  { session_id },
  userId,
  callerSession = null,
  getAllowedRepoIds = null
) {
  if (session_id == null) return null;
  return requireSession(app, session_id, userId, callerSession, getAllowedRepoIds);
}

export async function resolveTargetSession(
  app,
  session_id,
  userId,
  callerSession = null,
  getAllowedRepoIds = null
) {
  if (session_id != null) {
    return requireSession(app, session_id, userId, callerSession, getAllowedRepoIds);
  }
  if (callerSession?.id != null) {
    return requireSession(app, callerSession.id, userId, callerSession, getAllowedRepoIds);
  }
  return null;
}

export async function requireOwnedSessionById(
  app,
  session_id,
  userId,
  callerSession = null,
  getAllowedRepoIds = null
) {
  if (session_id == null) return { session: null, error: 'Provide session_id' };
  const session = await requireSession(app, session_id, userId, callerSession, getAllowedRepoIds);
  if (!session) return { session: null, error: 'Session not found' };
  return { session, error: null };
}

export function applySessionSearchFilters(
  query,
  filters,
  userId,
  { allowedRepoIds = null, callerIntegrationId = null } = {}
) {
  if (filters.list_scope === 'shared') {
    query.where('sessions.is_shared', 1).whereNot('sessions.user_id', userId);
  } else if (filters.list_scope === 'mine') {
    query.where('sessions.user_id', userId);
  } else {
    query.where(function ownerOrShared() {
      this.where('sessions.user_id', userId).orWhere('sessions.is_shared', 1);
    });
  }
  if (!filters.include_archived) query.whereNull('sessions.archived_at');
  if (filters.repo_id != null) query.where('sessions.repo_id', filters.repo_id);
  if (filters.is_global) query.where('sessions.is_global', true);
  if (filters.integration_id != null) {
    query.where('sessions.integration_id', Number(filters.integration_id));
  }
  if (allowedRepoIds != null) {
    const allowedIds = [...allowedRepoIds];
    query.where(function restrictToAllowedReposOrSameIntegration() {
      if (allowedIds.length > 0 && callerIntegrationId != null) {
        this.whereIn('sessions.repo_id', allowedIds).orWhere(function sameIntegration() {
          this.where('sessions.is_global', true).andWhere(
            'sessions.integration_id',
            callerIntegrationId
          );
        });
      } else if (allowedIds.length > 0) {
        this.whereIn('sessions.repo_id', allowedIds);
      } else if (callerIntegrationId != null) {
        this.where('sessions.is_global', true).andWhere(
          'sessions.integration_id',
          callerIntegrationId
        );
      } else {
        this.whereRaw('1 = 0');
      }
    });
  }
  if (filters.base_branch) query.where('sessions.base_branch', filters.base_branch);
  if (filters.remote_branch) query.where('sessions.remote_branch', filters.remote_branch);
  if (filters.target_branch) {
    query.where((q) => {
      q.where('sessions.local_branch', filters.target_branch).orWhere(
        'sessions.remote_branch',
        filters.target_branch
      );
    });
  }
  if (filters.loop_id != null) query.where('sessions.loop_id', filters.loop_id);
  if (filters.created_after) query.where('sessions.created_at', '>=', filters.created_after);
  if (filters.created_before) query.where('sessions.created_at', '<=', filters.created_before);
  if (filters.q?.trim()) {
    const term = `%${filters.q.trim()}%`;
    query.where((q) => {
      q.where('sessions.label', 'like', term).orWhere('sessions.initial_prompt', 'like', term);
    });
  }
  return query;
}

/** Matches `source` / `subtype` checked in client ChatMessage for MCP styling. */
export function buildMcpUserMessageJson(text, mcpSender = null) {
  const payload = {
    type: 'user',
    source: 'mcp',
    subtype: 'mcp',
    content: text,
  };
  if (mcpSender) payload.mcp_sender = mcpSender;
  return JSON.stringify(payload);
}

export function summarizeAssistantMessage(row) {
  if (!row) return null;
  let parsed;
  try {
    parsed = JSON.parse(row.message_json);
  } catch {
    parsed = null;
  }
  return {
    id: row.id,
    type: row.type,
    subtype: row.subtype ?? null,
    created_at: row.created_at,
    message: parsed?.message ?? null,
    message_json: row.message_json,
  };
}
