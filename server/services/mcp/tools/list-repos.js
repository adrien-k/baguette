import { ok } from '../lib/result.js';
import { isRepoAllowed } from '../lib/integration-repo-access.js';

export function createListReposTool(ctx) {
  const { app, userParams, getAllowedRepoIds } = ctx;
  return {
    name: 'ListRepos',
    description:
      'List repositories linked to your Baguette account (id, full_name, default_branch, session_count).',
    schema: {},
    handler: async () => {
      const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
      const repos = await app.service('repos').find(userParams);
      const rawList = Array.isArray(repos) ? repos : (repos?.data ?? []);
      const filtered = rawList.filter((r) => {
        if (allowedRepoIds != null && !isRepoAllowed(allowedRepoIds, r.id)) return false;
        return true;
      });
      const list = filtered.map((r) => ({
        id: r.id,
        full_name: r.full_name,
        default_branch: r.default_branch,
        session_count: r.session_count ?? 0,
        exists_on_fs: r.exists_on_fs ?? false,
      }));
      return ok({ repos: list });
    },
  };
}
