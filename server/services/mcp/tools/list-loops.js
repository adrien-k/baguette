import { z } from 'zod';
import { ok } from '../lib/result.js';
import {
  isLoopAllowedUnderRepoRestriction,
  resolveAllowedRepoFullNames,
} from '../lib/integration-repo-access.js';

export function createListLoopsTool(ctx) {
  const { app, userId, getAllowedRepoIds } = ctx;
  const userParams = { provider: 'rest', user: { id: userId } };
  return {
    name: 'ListLoops',
    description: 'List your scheduled session loops and loops shared with you, newest first.',
    schema: {
      repo_full_name: z.string().optional().describe('Filter by repository full name'),
      is_global: z.boolean().optional().describe('Filter to global loops'),
    },
    handler: async ({ repo_full_name, is_global } = {}) => {
      const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
      const allowedRepoNames =
        allowedRepoIds != null
          ? await resolveAllowedRepoFullNames(app.get('db'), userId, allowedRepoIds)
          : null;
      if (allowedRepoNames != null) {
        if (is_global) return ok({ loops: [] });
        if (repo_full_name && !allowedRepoNames.has(repo_full_name)) {
          return ok({ loops: [] });
        }
      }
      const query = {};
      if (repo_full_name) query.repo_full_name = repo_full_name;
      if (is_global) query.is_global = true;
      const result = await app.service('loops').find({
        ...userParams,
        query: { ...query, list_scope: 'all' },
      });
      const rawLoops = Array.isArray(result) ? result : (result?.data ?? []);
      const loops =
        allowedRepoNames == null
          ? rawLoops
          : rawLoops.filter((loop) => isLoopAllowedUnderRepoRestriction(allowedRepoNames, loop));
      return ok({ loops });
    },
  };
}
