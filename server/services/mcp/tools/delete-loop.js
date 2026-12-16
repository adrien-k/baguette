import { z } from 'zod';
import { ok, fail, mcpReadOnlyBlocked } from '../lib/result.js';
import {
  isLoopAllowedUnderRepoRestriction,
  resolveAllowedRepoFullNames,
} from '../lib/integration-repo-access.js';

export function createDeleteLoopTool(ctx) {
  const { app, userId, getAllowedRepoIds } = ctx;
  const userParams = { provider: 'rest', user: { id: userId } };
  return {
    name: 'DeleteLoop',
    description: 'Delete a loop permanently.',
    schema: { loop_id: z.number().int() },
    handler: async ({ loop_id }) => {
      const blocked = mcpReadOnlyBlocked(ctx);
      if (blocked) return blocked;
      try {
        const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
        if (allowedRepoIds != null) {
          const loop = await app.service('loops').get(loop_id, userParams);
          const allowedRepoNames = await resolveAllowedRepoFullNames(
            app.get('db'),
            userId,
            allowedRepoIds
          );
          if (!isLoopAllowedUnderRepoRestriction(allowedRepoNames, loop)) {
            return fail('Loop not found');
          }
        }
        await app.service('loops').remove(loop_id, userParams);
        return ok({ deleted: true, loop_id });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
