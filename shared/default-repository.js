import { GLOBAL_SCOPE } from './session-scope.js';

/** `default_repo_id` null means follow the latest session (including Global). */
export function usesLatestSessionForDefaultRepo(defaultRepoId) {
  return defaultRepoId == null;
}

/**
 * Target scope for the All-sessions builder (`full_name` or {@link GLOBAL_SCOPE}).
 * @param {object} options
 * @param {number | null | undefined} options.defaultRepoId — stored user setting
 * @param {Array<{ id: number | string, full_name: string }>} options.linkedRepos
 * @param {{ repo_id?: number | null, is_global?: boolean } | null | undefined} options.latestSession
 */
export function resolveBuilderDefaultTargetScope({ defaultRepoId, linkedRepos, latestSession }) {
  if (defaultRepoId != null) {
    const linkedRepo = linkedRepos?.find((r) => String(r.id) === String(defaultRepoId));
    return linkedRepo?.full_name ?? GLOBAL_SCOPE;
  }
  if (!latestSession?.repo_id || latestSession?.is_global) {
    return GLOBAL_SCOPE;
  }
  const linkedRepo = linkedRepos?.find((r) => String(r.id) === String(latestSession.repo_id));
  return linkedRepo?.full_name ?? GLOBAL_SCOPE;
}
