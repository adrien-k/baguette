/** Navbar / dashboard: list sessions across every repository. */
export const ALL_REPOS = '__all__';

/** Navbar / dashboard: sessions and loops others have shared with the current user. */
export const SHARED_SCOPE = '__shared__';

/** Navbar / dashboard: prefix for per-integration session scope values (`__integration__:<id>`). */
export const INTEGRATION_SCOPE_PREFIX = '__integration__:';

export function integrationScope(id) {
  if (id == null) return null;
  const str = String(id).trim();
  if (!str) return null;
  return `${INTEGRATION_SCOPE_PREFIX}${str}`;
}

export function isIntegrationScope(value) {
  return typeof value === 'string' && value.startsWith(INTEGRATION_SCOPE_PREFIX);
}

export function integrationIdFromScope(value) {
  if (!isIntegrationScope(value)) return null;
  const raw = value.slice(INTEGRATION_SCOPE_PREFIX.length);
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

export function isIntegrationPath(pathname) {
  if (!pathname) return false;
  return /^\/integrations\/\d+(?:\/|$)/.test(pathname);
}

export function integrationIdFromPathname(pathname) {
  if (!pathname) return null;
  const match = pathname.match(/^\/integrations\/(\d+)(?:\/|$)/);
  return match ? Number(match[1]) : null;
}

/** URL segment for the in-app “new session” form (`…/sessions/new`). */
export const NEW_SESSION_ROUTE_ID = 'new';

/** URL segment for the in-app “new loop” form (`…/loops/new`). */
export const NEW_LOOP_ROUTE_ID = 'new';

export function isNewSessionRouteId(routeValue) {
  return routeValue === NEW_SESSION_ROUTE_ID;
}

export function isNewLoopRouteId(routeValue) {
  return routeValue === NEW_LOOP_ROUTE_ID;
}

/** Session workspace home (list + new-session form): `/`, `/global`, `/shared`, `/repos/:id`, `/integrations/:id`. */
export function isSessionHomePathname(pathname) {
  if (!pathname) return false;
  if (pathname === '/' || pathname === '/global' || pathname === '/shared') return true;
  return /^\/repos\/\d+$/.test(pathname) || /^\/integrations\/\d+$/.test(pathname);
}

/** Loops workspace home (list + new-loop form): `/loops`, `/global/loops`, `/shared/loops`, `/repos/:id/loops`. */
export function isLoopHomePathname(pathname) {
  if (!pathname) return false;
  if (pathname === '/loops' || pathname === '/global/loops' || pathname === '/shared/loops') {
    return true;
  }
  return /^\/repos\/\d+\/loops$/.test(pathname);
}

/** True when the dashboard shows a session or loop workspace — a specific session/loop (detail)
 * or the creation form (`…/sessions/new`, `…/loops/new`) — rather than the list home.
 * Mobile layouts use this to drop the global navbar in favor of the workspace header's back link. */
export function isSessionWorkspacePathname(pathname) {
  if (!pathname) return false;
  if (isSessionHomePathname(pathname) || isLoopHomePathname(pathname)) return false;
  return (
    /^\/(?:(?:global|shared)\/)?sessions\/[^/]+$/.test(pathname) ||
    /^\/(?:(?:global|shared)\/)?loops\/[^/]+$/.test(pathname) ||
    /^\/repos\/\d+\/(?:sessions|loops)\/[^/]+$/.test(pathname) ||
    /^\/integrations\/\d+\/sessions\/[^/]+$/.test(pathname)
  );
}

/** Navbar / dashboard: sessions that are not tied to a single repository. */
export const GLOBAL_SCOPE = '__global__';

export function isGlobalSession(session) {
  return Boolean(session?.is_global);
}

/** Strip `/loops` list or edit suffix so agent-scope helpers see the equivalent agents path. */
export function agentsScopePathFromPathname(pathname) {
  if (!pathname) return '/';
  const stripped = pathname.replace(/\/loops(\/[^/]+)?$/, '');
  return stripped || '/';
}

/** True when the dashboard is showing loops (list or edit). */
export function isLoopsPath(pathname) {
  if (!pathname) return false;
  return pathname === '/loops' || pathname.endsWith('/loops') || pathname.includes('/loops/');
}

/** True on All sessions (`/`), unscoped session view (`/sessions/:id`), and unscoped loops (`/loops/…`). */
export function isAllSessionsPath(pathname) {
  if (!pathname) return false;
  const scopePath = agentsScopePathFromPathname(pathname);
  return scopePath === '/' || scopePath.startsWith('/sessions/');
}

/** True on Shared with me (`/shared`, `/shared/sessions/:id`, `/shared/loops/…`). */
export function isSharedWithMePath(pathname) {
  if (!pathname) return false;
  const scopePath = agentsScopePathFromPathname(pathname);
  return scopePath === '/shared' || scopePath.startsWith('/shared/');
}

/** Dashboard home for agents in the current picker scope (All sessions, Shared with me, Global, Integration, or a repo). */
export function homeUrlForScope({
  fromAllSessions,
  fromSharedWithMe,
  selectedRepo,
  repoId,
  integrationId,
} = {}) {
  if (fromSharedWithMe) return '/shared';
  if (fromAllSessions) return '/';
  const resolvedIntegrationId =
    integrationId != null ? integrationId : integrationIdFromScope(selectedRepo);
  if (resolvedIntegrationId != null) return `/integrations/${resolvedIntegrationId}`;
  if (selectedRepo === ALL_REPOS || !selectedRepo) return '/';
  if (selectedRepo === SHARED_SCOPE) return '/shared';
  if (selectedRepo === GLOBAL_SCOPE) return '/global';
  if (repoId == null) return '/';
  return `/repos/${repoId}`;
}

/** Dashboard home for loops in the current picker scope. */
export function loopsHomeUrlForScope({
  fromAllSessions,
  fromSharedWithMe,
  selectedRepo,
  repoId,
} = {}) {
  if (fromSharedWithMe) return '/shared/loops';
  if (fromAllSessions || selectedRepo === ALL_REPOS || !selectedRepo) return '/loops';
  if (selectedRepo === SHARED_SCOPE) return '/shared/loops';
  if (selectedRepo === GLOBAL_SCOPE) return '/global/loops';
  if (repoId == null) return '/loops';
  return `/repos/${repoId}/loops`;
}

function scopedItemUrl(id, segment, scope) {
  const home = homeUrlForScope(scope);
  if (!id) return home;
  if (home === '/') return `/${segment}/${id}`;
  return `${home}/${segment}/${id}`;
}

/** Session URL that stays in the same picker scope as `homeUrlForScope`. */
export function sessionUrlForScope(sessionId, scope) {
  return scopedItemUrl(sessionId, 'sessions', scope);
}

/** Loop-edit URL that stays in the same picker scope as `loopsHomeUrlForScope`. */
export function loopEditUrlForScope(loopId, scope) {
  const home = loopsHomeUrlForScope(scope);
  if (!loopId) return home;
  return `${home}/${loopId}`;
}

export function sessionHref(session, { fromAllSessions } = {}) {
  if (!session?.id) return '/';
  if (fromAllSessions) return `/sessions/${session.id}`;
  if (session.integration_id != null) {
    return `/integrations/${session.integration_id}/sessions/${session.id}`;
  }
  if (isGlobalSession(session) || !session.repo_id) {
    return `/global/sessions/${session.id}`;
  }
  return `/repos/${session.repo_id}/sessions/${session.id}`;
}

/**
 * Git / PR / current-repo MCP tools that do not apply when the agent cwd is the
 * shared `repos/` folder rather than a single worktree.
 */
/** MCP tools omitted for `agent_type` subagent (delegated work; no session shipping or PR ownership). */
export const SUBAGENT_EXCLUDED_MCP_TOOLS = [
  'UpdateSession',
  'UpdateIssueStatus',
  // Session shipping stays with the parent builder: pushing can retarget
  // remote_branch and open the Push modal, which is the parent's decision.
  'GitPush',
  'StartSubagent',
  'CreateSession',
  'UpsertLoop',
  'DeleteLoop',
  'UpsertSkill',
  'DeleteSkill',
  'ConfigRepoPrompt',
  'StartReview',
  'ContinueReview',
  // Fleet orchestration is the parent's job: a subagent must not unsubscribe
  // wake-ups or inspect other sessions. StopAgent and WatchAgent stay available;
  // those tools reject a session-wide stop and a persistent subscription.
  'UnwatchAgent',
  'PrComment',
  'EditPrComment',
  'PrReview',
  'PrMarkCommentViewed',
  'PrComments',
  'PrWorkflows',
  'PrWorkflowLogs',
  'AddGithubLabel',
  'PrAction',
  'ListGithubPrs',
  'ListGithubTags',
];

/**
 * MCP tools omitted on inbound HTTP MCP (`/api/mcp`) — no caller session/agent;
 * subagent and fleet orchestration belong to in-session builder turns.
 */
export const EXTERNAL_MCP_EXCLUDED_TOOLS = [
  'StartSubagent',
  'StopAgent',
  'WatchAgent',
  'UnwatchAgent',
];

/** Tools that mutate account or session state; omitted for read-only MCP clients. */
export const EXTERNAL_MCP_WRITE_TOOLS = [
  'UpsertSkill',
  'DeleteSkill',
  'CreateSession',
  'UpdateModelPricing',
  'RecomputeUsageCosts',
  'CreateAgentMessage',
  'UpsertLoop',
  'DeleteLoop',
];

export const GLOBAL_SESSION_EXCLUDED_MCP_TOOLS = [
  'StartSubagent',
  'GitPull',
  'GitPush',
  'GitFetch',
  // PR write tools stay global-excluded; read-only inspection (GetGithubPr, PrComments,
  // PrWorkflows, ListGithubPrs) is session_id-parameterized and allowed.
  'PrMarkCommentViewed',
  'PrComment',
  'EditPrComment',
  'PrReview',
  'AddGithubLabel',
  'PrAction',
  'ConfigRepoPrompt',
  'ListProjectCommands',
  'RunTask',
  'AwaitDetachedTask',
];
