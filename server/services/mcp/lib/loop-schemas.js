import { z } from 'zod';
import { agentCreatedModelSchemaFields } from './agent-created-model-fields.js';

const loopScheduleSchema = {
  schedule_type: z
    .enum(['interval', 'daily', 'weekly', 'manual'])
    .describe('Recurrence type (manual = run only when triggered)'),
  interval_minutes: z.number().int().optional().describe('For schedule_type interval'),
  time_of_day: z
    .string()
    .nullable()
    .optional()
    .describe(
      'HH:MM for daily/weekly schedules, or optional HH:MM starting time for interval schedules'
    ),
  days_of_week: z
    .array(z.number().int().min(0).max(6))
    .optional()
    .describe('0=Sunday … 6=Saturday; required for weekly; optional for daily (omit = every day)'),
  timezone: z.string().optional().describe('IANA timezone, e.g. America/New_York'),
};

function loopBodySchema(modelFields) {
  return {
    name: z.string().optional(),
    base_branch: z.string().optional(),
    prompt: z.string().optional(),
    initial_message: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Optional initial message prepended to prompt when starting a new session in a single-session loop'
      ),
    create_new_branch: z.boolean().optional(),
    auto_push: z.boolean().optional(),
    single_session: z.boolean().optional(),
    clear_context: z
      .boolean()
      .optional()
      .describe(
        'Single-session loops only. When true, each run clears the agent SDK context before sending the recurring prompt (instead of compacting).'
      ),
    limit_context_to_last_message: z
      .boolean()
      .optional()
      .describe(
        'Single-session loops with clear_context only. When true, each run also carries the previous assistant message (placeholder in chat) into the next turn.'
      ),
    ...modelFields,
    plugins: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
    is_global: z.boolean().optional(),
    is_shared: z
      .boolean()
      .optional()
      .describe('When true, every authenticated user on this instance can open the loop'),
    ...loopScheduleSchema,
  };
}

/** UpsertLoop create: creation must satisfy the Agent-created model policy (e.g. a preset in Presets-only mode). */
export function loopCreateSchema(mode) {
  return loopBodySchema(agentCreatedModelSchemaFields(mode));
}

/** UpsertLoop update: nothing but loop_id is required, and an unrelated patch never needs model fields. */
export function loopPatchSchema(mode) {
  return loopBodySchema(agentCreatedModelSchemaFields(mode, { patch: true }));
}
