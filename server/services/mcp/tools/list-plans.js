import { z } from 'zod';

export function createListPlansTool(h) {
  return {
    name: 'ListPlans',
    description:
      'List session plans (`id`, `ref`, `status`, `markdown`). Optional `status` filter (`open` or `completed`). ' +
      'Pass `plan_id`, `ref`, or `current: true` to read one plan instead of the list (`current` defaults to this agent’s `current_plan_id`). ' +
      'Also returns this agent’s `current_plan_id` (null if unattached). Use after **Run the plan** (message only) to recover `plan_id`/`ref` for StartPlan when CreatePlan results are not in this turn.',
    schema: {
      status: z
        .enum(['open', 'completed'])
        .optional()
        .describe('Filter by plan status (ignored when reading one plan)'),
      plan_id: z.number().int().optional().describe('Read this plan by id instead of listing'),
      ref: z
        .number()
        .int()
        .optional()
        .describe('Read this plan by session-relative ref instead of listing'),
      current: z
        .boolean()
        .optional()
        .describe(
          "When true, read this agent's current plan (same as passing its current_plan_id)"
        ),
    },
    handler: h.listPlans,
  };
}
