import { isGlobalSession } from '../../../../shared/session-scope.js';

/**
 * Parse `allowed_repo_ids` from a JSON string/array or config object.
 *
 * Returns `null` when unrestricted (`allowed_repo_ids` is omitted or `null`),
 * or a `Set<number>` of permitted repository IDs when an array is configured
 * (an empty array yields an empty Set, blocking all repositories).
 */
export function parseAllowedRepoIds(rawInput) {
  if (rawInput == null || rawInput === '') return null;
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      return null;
    }
  }
  let list = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.allowed_repo_ids)) {
    list = parsed.allowed_repo_ids;
  }
  if (!list) return null;

  const ids = new Set();
  for (const raw of list) {
    const num = Number(raw);
    if (Number.isInteger(num) && num > 0) {
      ids.add(num);
    }
  }
  return ids;
}

async function readUserIntegrationSetting(db, userId, integrationId) {
  if (userId == null || integrationId == null) return null;
  try {
    return (
      (await db('user_integration_settings')
        .where({ user_id: userId, integration_id: integrationId })
        .select('allowed_repo_ids_json')
        .first()) ?? null
    );
  } catch {
    return null;
  }
}

function intersectIdSets(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = new Set();
  for (const id of a) {
    if (b.has(id)) out.add(id);
  }
  return out;
}

/**
 * Resolve the allowed repository ID set for a session's integration.
 * Slack: intersection of app-level `integrations.config_json.allowed_repo_ids` and
 *   per-user `user_integration_settings.allowed_repo_ids_json` (when set).
 * Telegram: per-user `user_integration_settings.allowed_repo_ids_json` for
 *   `(session.user_id, session.integration_id)`, falling back to `user_telegram_settings`.
 * Returns `null` when the session is not tied to an integration or when unrestricted.
 */
export async function resolveAllowedRepoIdsForSession(db, session) {
  if (!db || session?.integration_id == null) return null;
  const integration = await db('integrations')
    .where({ id: session.integration_id })
    .select('type', 'config_json')
    .first();
  if (!integration) return null;

  const userSetting = await readUserIntegrationSetting(db, session.user_id, session.integration_id);
  const userIdsRaw = parseAllowedRepoIds(userSetting?.allowed_repo_ids_json);
  const userIds = userIdsRaw != null && userIdsRaw.size === 0 ? null : userIdsRaw;

  if (integration.type === 'slack') {
    let config = {};
    try {
      config = JSON.parse(integration.config_json || '{}');
    } catch {
      config = {};
    }
    const appIdsRaw = parseAllowedRepoIds(config.allowed_repo_ids);
    // Slack UI: empty list means every repository (same as serializeRepoScope).
    const appIds = appIdsRaw != null && appIdsRaw.size === 0 ? null : appIdsRaw;
    return intersectIdSets(appIds, userIds);
  }

  if (session.user_id == null) return null;
  if (userSetting && userSetting.allowed_repo_ids_json != null) {
    return parseAllowedRepoIds(userSetting.allowed_repo_ids_json);
  }
  const row = await db('user_telegram_settings')
    .where({ user_id: session.user_id })
    .select('allowed_repo_ids_json')
    .first();
  return parseAllowedRepoIds(row?.allowed_repo_ids_json);
}

async function queryAllowedReposByIds(db, userId, allowedIds) {
  if (allowedIds == null) return null;
  if (allowedIds.size === 0) return [];
  const query = db('repos')
    .whereIn('repos.id', [...allowedIds])
    .whereNull('repos.deleted_at')
    .select('repos.id', 'repos.full_name', 'repos.stripped_name')
    .orderBy('repos.full_name', 'asc');
  if (userId != null) {
    query.join('user_repos', 'repos.id', 'user_repos.repo_id').where('user_repos.user_id', userId);
  }
  const rows = await query;
  return rows.map((r) => ({
    id: r.id,
    full_name: r.full_name,
    stripped_name: r.stripped_name,
  }));
}

/**
 * Resolve the allowed linked repositories (`{ id, full_name, stripped_name }[]`)
 * for a session's integration, or `null` if unrestricted.
 */
export async function resolveAllowedReposForSession(db, session) {
  const allowedIds = await resolveAllowedRepoIdsForSession(db, session);
  return queryAllowedReposByIds(db, session?.user_id ?? null, allowedIds);
}

/** Whether `repoId` is permitted under `allowedRepoIds` (`null` = unrestricted). */
export function isRepoAllowed(allowedRepoIds, repoId) {
  if (allowedRepoIds == null) return true;
  if (repoId == null) return false;
  return allowedRepoIds.has(Number(repoId));
}

/**
 * Whether `targetSession` may be read/controlled by `callerSession` under an
 * integration's `allowedRepoIds` restriction (`null` = unrestricted).
 */
export function isSessionAccessibleUnderRepoRestriction(
  allowedRepoIds,
  targetSession,
  callerSession
) {
  if (allowedRepoIds == null) return true;
  if (!targetSession) return false;
  if (callerSession?.id != null && Number(targetSession.id) === Number(callerSession.id)) {
    return true;
  }
  if (targetSession.repo_id != null) {
    return allowedRepoIds.has(Number(targetSession.repo_id));
  }
  if (isGlobalSession(targetSession)) {
    return (
      targetSession.integration_id != null &&
      callerSession?.integration_id != null &&
      Number(targetSession.integration_id) === Number(callerSession.integration_id)
    );
  }
  return false;
}

/**
 * Resolve the allowed `repo_full_name` set for loop filtering/validation,
 * or `null` when unrestricted.
 */
export async function resolveAllowedRepoFullNames(db, userId, allowedRepoIds) {
  if (allowedRepoIds == null) return null;
  const repos = await queryAllowedReposByIds(db, userId, allowedRepoIds);
  return new Set(repos.map((r) => r.full_name));
}

/** Whether a loop row is accessible under an integration's allowed repository full names. */
export function isLoopAllowedUnderRepoRestriction(allowedRepoFullNames, loop) {
  if (allowedRepoFullNames == null) return true;
  if (!loop) return false;
  if (loop.is_global) return false;
  return Boolean(loop.repo_full_name && allowedRepoFullNames.has(loop.repo_full_name));
}

function parseIntegrationContext(rawContext) {
  if (!rawContext) return {};
  if (typeof rawContext === 'object') return rawContext;
  if (typeof rawContext === 'string') {
    try {
      const parsed = JSON.parse(rawContext);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Load integration metadata for `CurrentSessionInfo`:
 * `{ id, type, name, chat_id, message_thread_id, allowed_repos }`.
 */
export async function loadIntegrationMetadataForSession(db, session) {
  if (!db || session?.integration_id == null) return null;
  const row = await db('integrations')
    .where({ id: session.integration_id })
    .select('id', 'type', 'name')
    .first();
  if (!row) return null;

  const ctx = parseIntegrationContext(session.integration_context_json);
  const allowedIds = await resolveAllowedRepoIdsForSession(db, session);
  const allowedRepos = await queryAllowedReposByIds(db, session.user_id ?? null, allowedIds);

  return {
    id: row.id,
    type: row.type,
    name: row.name,
    chat_id: ctx.chat_id ?? null,
    message_thread_id: ctx.message_thread_id ?? null,
    allowed_repos:
      allowedRepos == null ? null : allowedRepos.map((r) => ({ id: r.id, full_name: r.full_name })),
  };
}
