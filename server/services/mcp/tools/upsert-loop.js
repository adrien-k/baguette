import { z } from 'zod';
import { normalizeSubagentDefaultMode } from '../../../../shared/subagent-default-mode.js';
import { ok, fail } from '../lib/result.js';
import { loopPatchSchema } from '../lib/loop-schemas.js';
import { applyLoopPresetModel } from '../lib/apply-loop-preset-model.js';
import { agentCreatedModelClause } from '../lib/agent-created-model-fields.js';

function loopPatchTouchesModel(patch) {
  if (patch.preset_model_id != null) return true;
  if (patch.agent_config_id != null) return true;
  if (patch.model != null && String(patch.model).trim() !== '') return true;
  if (patch.model_params != null) return true;
  return false;
}

export function createUpsertLoopTool(ctx) {
  const { app, userId, user } = ctx;
  const mode = normalizeSubagentDefaultMode(user?.subagent_default_mode);
  const userParams = { provider: 'rest', user: { id: userId } };
  return {
    name: 'UpsertLoop',
    description:
      'Create or update a recurring session loop (same fields as the dashboard loop form). ' +
      'Omit loop_id to create: prompt and schedule fields are required. Pass is_global for a global loop, or repo_full_name and base_branch for a repo loop. ' +
      'Pass loop_id to patch that loop; only include fields to change. ' +
      agentCreatedModelClause(mode, 'loop'),
    schema: {
      loop_id: z
        .number()
        .int()
        .optional()
        .describe('Loop id. Omit to create; pass to update that loop'),
      repo_full_name: z.string().optional(),
      ...loopPatchSchema(mode),
    },
    handler: async ({ loop_id, ...data }) => {
      try {
        if (loop_id == null) {
          await applyLoopPresetModel(app, userId, data);
          const loop = await app.service('loops').create(data, userParams);
          return ok({ loop });
        }
        if (loopPatchTouchesModel(data)) {
          await applyLoopPresetModel(app, userId, data);
        }
        const loop = await app.service('loops').patch(loop_id, data, userParams);
        return ok({ loop });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
