/**
 * Query key factory — the single map of every cache entry shape.
 *
 * Keys nest `[domain, kind, ...args]` so invalidation can target a whole
 * domain (`['sessions']`), one kind (`['sessions','list']`), or one entry.
 * React Query hashes keys with sorted object keys, so list-query objects are
 * stable across rebuilds of the same filter.
 */

/** @param {number|string|null|undefined} id */
const idPart = (id) => (id == null ? null : String(id));

export const sessionKeys = {
  all: ['sessions'],
  listsRoot: ['sessions', 'list'],
  /** @param {object} listQuery Feathers query describing the list filter */
  list: (listQuery) => ['sessions', 'list', listQuery ?? {}],
  /** @param {number|string} id */
  detail: (id) => ['sessions', 'detail', idPart(id)],
  /** Live issue/task counts overlay for one session detail. */
  counts: (id) => ['sessions', 'counts', idPart(id)],
  /** Branch or single-commit diff text. `refreshNonce` forces a new fetch. */
  diff: (id, commit = 'all', file = '', refreshNonce = 0) => [
    'sessions',
    'diff',
    idPart(id),
    commit || 'all',
    file ?? '',
    refreshNonce,
  ],
  /** Changed files vs base, or vs one commit when `commitSha` is set. */
  changedFiles: (id, commitSha = null) => {
    const key = ['sessions', 'changed-files', idPart(id)];
    if (commitSha) key.push(String(commitSha));
    return key;
  },
  /** Commits on the session branch vs its base. */
  branchCommits: (id) => ['sessions', 'branch-commits', idPart(id)],
  /** Unpushed commit count for the push badge. */
  commitsToPush: (id) => ['sessions', 'commits-to-push', idPart(id)],
  /** `.baguette.yaml` tasks for the session task panel. */
  configCommands: (id) => ['sessions', 'config-commands', idPart(id)],
  /** Composer recipes (built-in + repo custom) for one agent type. */
  chatRecipes: (id, agentType = 'builder') => [
    'sessions',
    'chat-recipes',
    idPart(id),
    agentType ?? 'builder',
  ],
  /** Standalone description-page projection. */
  description: (id) => ['sessions', 'description', idPart(id)],
};

export const messageKeys = {
  all: ['messages'],
  /** @param {number|string} sessionId @param {number|string|null} agentId */
  session: (sessionId, agentId = null) => ['messages', idPart(sessionId), idPart(agentId)],
};

export const repoKeys = {
  all: ['repos'],
  /** User-visible repo list (`repos.find`). */
  list: () => ['repos', 'list'],
  /** Every repo registered on the instance (settings admin list). */
  allRegistered: () => ['repos', 'all-registered'],
};

export const taskKeys = {
  all: ['tasks'],
  listsRoot: ['tasks', 'list'],
  /** @param {{sessionId?: number|string|null, status?: string|null}} filter */
  list: (filter) => ['tasks', 'list', filter ?? {}],
};

export const currentUserKeys = {
  all: ['current-user'],
  /** @param {number|string} id */
  detail: (id) => ['current-user', idPart(id)],
};

export const branchKeys = {
  all: ['branches'],
  repo: (fullName) => ['branches', 'repo', fullName],
};

export const loopKeys = {
  all: ['loops'],
  list: (query) => ['loops', 'list', query ?? {}],
};

export const agentModelPresetKeys = {
  all: ['agent-model-presets'],
  list: () => ['agent-model-presets', 'list'],
};

export const sessionIssueKeys = {
  all: ['session-issues'],
  session: (sessionId) => ['session-issues', idPart(sessionId)],
  /** Closed-issue rows loaded when the review section is expanded. */
  closed: (sessionId) => ['session-issues', idPart(sessionId), 'closed'],
  /** `$limit: 0` total for closed issues. */
  closedCount: (sessionId) => ['session-issues', idPart(sessionId), 'closed-count'],
};

/** Agents belonging to one session (full rows, not the session-detail summary). */
export const agentKeys = {
  all: ['agents'],
  list: (sessionId) => ['agents', 'list', idPart(sessionId)],
};

/** Account agent configurations (SDK connections). */
export const agentConfigKeys = {
  all: ['agent-configs'],
  list: () => ['agent-configs', 'list'],
};

/** Composer queue for one session, oldest first. */
export const queuedMessageKeys = {
  all: ['queued-messages'],
  session: (sessionId) => ['queued-messages', idPart(sessionId)],
};

/** SDK plugin metadata from `agent-configs.getSdkMetas`. */
export const sdkMetaKeys = {
  all: ['sdk-metas'],
  list: () => ['sdk-metas', 'list'],
};

/** Host system-information snapshot for the navbar. */
export const liveMetricsKeys = {
  all: ['live-metrics'],
};

/** Usage-service active agent rows. */
export const activeAgentKeys = {
  all: ['active-agents'],
  /** @param {number|string|null} userId */
  list: (userId = null) => ['active-agents', 'list', idPart(userId)],
};

export const sessionPlanKeys = {
  all: ['session-plans'],
  session: (sessionId) => ['session-plans', idPart(sessionId)],
};

/** Active agents the given agent is watching (turn-end observer rows). */
export const agentWatchKeys = {
  all: ['agent-watches'],
  /** @param {number|string} observerAgentId */
  observer: (observerAgentId) => ['agent-watches', idPart(observerAgentId)],
};

export const sessionTodoKeys = {
  all: ['session-todos'],
  session: (sessionId, openOnly) => ['session-todos', idPart(sessionId), openOnly ? 'open' : 'all'],
};

export const taskLogKeys = {
  all: ['task-logs'],
  task: (taskId) => ['task-logs', idPart(taskId)],
};

export const sessionUsageKeys = {
  all: ['session-usage'],
  session: (sessionId) => ['session-usage', idPart(sessionId)],
};

/** Usage-service drilldowns and spend-budget snapshots. */
export const usageKeys = {
  all: ['usage'],
  /** @param {{ session_id?: number|string|null, user_id?: number|string|null, loop_id?: number|string|null }} filter */
  budgetStatus: (filter) => ['usage', 'budget-status', filter ?? {}],
  /** @param {object} filter usage page filters */
  topSessions: (filter) => ['usage', 'top-sessions', filter ?? {}],
  /** @param {object} filter usage page filters */
  byLoop: (filter) => ['usage', 'by-loop', filter ?? {}],
};

export const subscriptionLimitsKeys = {
  all: ['subscription-limits'],
  provider: (agentSdk, agentConfigId) => [
    'subscription-limits',
    agentSdk ?? null,
    idPart(agentConfigId),
  ],
};

export const systemInfoKeys = {
  all: ['system-info'],
};

/** Admin storage breakdown and Docker usage on `/system`. */
export const systemMaintenanceKeys = {
  all: ['system-maintenance'],
  /** @param {number} [refreshNonce] bumps when the admin asks for a fresh scan */
  breakdown: (refreshNonce = 0) => ['system-maintenance', 'breakdown', refreshNonce],
  docker: (refreshNonce = 0) => ['system-maintenance', 'docker', refreshNonce],
  homeCaches: (refreshNonce = 0) => ['system-maintenance', 'home-caches', refreshNonce],
};

export const usageModelPricingKeys = {
  all: ['usage-model-pricing'],
  list: () => ['usage-model-pricing', 'list'],
};

export const integrationKeys = {
  all: ['integrations'],
  list: () => ['integrations', 'list'],
};

export const userIntegrationSettingsKeys = {
  all: ['user-integration-settings'],
  list: () => ['user-integration-settings', 'list'],
  slackLinks: () => ['user-integration-settings', 'slack-links'],
};

export const userTelegramSettingsKeys = {
  all: ['user-telegram-settings'],
  me: () => ['user-telegram-settings', 'me'],
};

export const mcpClientKeys = {
  all: ['mcp-clients'],
  list: () => ['mcp-clients', 'list'],
};

export const sessionImageKeys = {
  all: ['session-images'],
  session: (sessionId) => ['session-images', idPart(sessionId)],
};

export const sessionFileKeys = {
  all: ['session-files'],
  session: (sessionId) => ['session-files', idPart(sessionId)],
};
