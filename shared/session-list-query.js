import {
  agentsScopePathFromPathname,
  integrationIdFromPathname,
  isAllSessionsPath,
  isGlobalSession,
  isSharedWithMePath,
} from './session-scope.js';
import { isSessionShownInAllSessionsView } from './session-all-sessions.js';
import { LIST_SCOPE_SHARED, normalizeListScope } from './session-sharing.js';

/** Custom `sessions.find` keys (not table columns). Stripped before Knex applies the query. */
export const SESSION_LIST_QUERY_FLAGS = [
  'include_archived',
  'include_loop_runs',
  'include_integration_sessions',
  'all_sessions',
  'list_scope',
  'q',
];

export function queryFlagEnabled(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function queryFlagDisabled(value) {
  return value === false || value === 0 || value === '0' || value === 'false';
}

/**
 * Feathers query for the dashboard / session sidebar list.
 * Scope comes from the URL; archived sessions and loop runs are always included.
 */
/**
 * Overlay sidebar UI filters (search text, hide toggles) on the path-scoped list query.
 * Toggle names describe what to hide; when on, the corresponding include_* flag is false.
 */
export function mergeSessionsListQuery(pathQuery, { q, hideLoops, hideArchived, hideBots } = {}) {
  const merged = { ...pathQuery };
  if (hideArchived) merged.include_archived = false;
  if (hideLoops) merged.include_loop_runs = false;
  if (hideBots && pathQuery?.integration_id == null) merged.include_integration_sessions = false;
  const trimmed = typeof q === 'string' ? q.trim() : '';
  if (trimmed) merged.q = trimmed;
  return merged;
}

export function sessionMatchesSearchQuery(session, q) {
  const term = typeof q === 'string' ? q.trim().toLowerCase() : '';
  if (!term) return true;
  const label = (session.label ?? '').toLowerCase();
  const prompt = (session.initial_prompt ?? '').toLowerCase();
  return label.includes(term) || prompt.includes(term);
}

export function sessionsListQueryFromPath(pathname) {
  const query = {
    include_archived: true,
    include_loop_runs: true,
  };
  const scopePath = agentsScopePathFromPathname(pathname);
  if (isSharedWithMePath(pathname)) {
    query.all_sessions = true;
    query.list_scope = LIST_SCOPE_SHARED;
    return query;
  }
  const integrationId = integrationIdFromPathname(pathname);
  if (integrationId != null) {
    query.integration_id = integrationId;
    return query;
  }
  if (!scopePath || isAllSessionsPath(pathname)) {
    query.all_sessions = true;
    return query;
  }
  if (scopePath.startsWith('/global')) {
    query.is_global = true;
    return query;
  }
  const repoMatch = scopePath.match(/^\/repos\/(\d+)/);
  if (repoMatch) {
    query.repo_id = Number(repoMatch[1]);
    return query;
  }
  query.all_sessions = true;
  return query;
}

/** Client-side match for socket create/patch against the active list query. */
export function sessionMatchesListQuery(session, query = {}, repos, { currentUserId } = {}) {
  if (!session) return false;
  if (!sessionMatchesSearchQuery(session, query.q)) return false;
  if (queryFlagDisabled(query.include_archived) && session.archived_at) return false;
  if (queryFlagDisabled(query.include_loop_runs) && session.loop_id) return false;
  if (queryFlagDisabled(query.include_integration_sessions) && session.integration_id != null) {
    return false;
  }
  const isSharedScope = normalizeListScope(query.list_scope) === LIST_SCOPE_SHARED;
  if (currentUserId != null) {
    const own = String(session.user_id) === String(currentUserId);
    if (isSharedScope) {
      if (!session.is_shared || own) return false;
      return true;
    }
    if (!own) {
      return false;
    }
  } else if (isSharedScope) {
    return Boolean(session.is_shared);
  }
  if (query.integration_id != null) {
    return (
      session.integration_id != null &&
      String(session.integration_id) === String(query.integration_id)
    );
  }
  if (queryFlagEnabled(query.all_sessions)) {
    return isSessionShownInAllSessionsView(session, repos);
  }
  if (query.is_global !== undefined && queryFlagEnabled(query.is_global)) {
    return isGlobalSession(session);
  }
  if (query.repo_id != null) {
    return String(session.repo_id) === String(query.repo_id);
  }
  return true;
}
