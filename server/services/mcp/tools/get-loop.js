import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import {
  isLoopAllowedUnderRepoRestriction,
  resolveAllowedRepoFullNames,
} from '../lib/integration-repo-access.js';

export function createGetLoopTool(ctx) {
  const { app, userId, getAllowedRepoIds } = ctx;
  const userParams = { provider: 'rest', user: { id: userId } };
  return {
    name: 'GetLoop',
    description: 'Get a single loop by id.',
    schema: { loop_id: z.number().int() },
    handler: async ({ loop_id }) => {
      try {
        const loop = await app.service('loops').get(loop_id, userParams);
        const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
        if (allowedRepoIds != null) {
          const allowedRepoNames = await resolveAllowedRepoFullNames(
            app.get('db'),
            userId,
            allowedRepoIds
          );
          if (!isLoopAllowedUnderRepoRestriction(allowedRepoNames, loop)) {
            return fail('Loop not found');
          }
        }
        return ok({ loop });
      } catch (err) {
        return fail(err.message ?? 'Loop not found');
      }
    },
  };
}
