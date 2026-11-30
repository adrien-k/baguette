import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { isRepoAllowed } from '../lib/integration-repo-access.js';
import { SESSION_LIST_COLUMNS, applySessionSearchFilters } from '../lib/session-resolution.js';

/** Each session row carries the primary builder's status so fleet views need no second call. */
function sessionsWithBuilderStatusQuery(db, columns) {
  return db('sessions')
    .leftJoin('users', 'users.id', 'sessions.user_id')
    .leftJoin('agents as builder', function joinPrimaryBuilder() {
      this.on('builder.session_id', 'sessions.id').andOn('builder.is_primary', db.raw('1'));
    })
    .select(columns.map((column) => `sessions.${column}`))
    .select('users.username as owner_username')
    .select('builder.id as builder_agent_id')
    .select('builder.status as builder_status');
}

export function createSearchSessionsTool(ctx) {
  const { app, userId, callerSession, getAllowedRepoIds } = ctx;
  return {
    name: 'SearchSessions',
    description:
      'Search your sessions and sessions shared with you. Matches label and initial_prompt for `q`. `remote_branch` matches the shared PR/push head. `target_branch` matches local_branch or remote_branch. Each result includes `builder_status` (running/approval/stopped/completed/failed) and `builder_agent_id`.',
    schema: {
      repo_id: z.number().int().optional().describe('Filter by repository id from ListRepos'),
      is_global: z.boolean().optional().describe('Filter to global sessions'),
      integration_id: z
        .number()
        .int()
        .optional()
        .describe('Filter sessions belonging to this integration'),
      q: z.string().optional().describe('Search in session label and initial_prompt'),
      base_branch: z.string().optional(),
      remote_branch: z
        .string()
        .optional()
        .describe('Filter by shared remote/PR branch (multiple sessions may match)'),
      target_branch: z.string().optional().describe('Matches local_branch or remote_branch'),
      created_after: z.string().optional().describe('ISO timestamp — sessions created at or after'),
      created_before: z
        .string()
        .optional()
        .describe('ISO timestamp — sessions created at or before'),
      loop_id: z.number().int().optional().describe('Filter sessions spawned by this loop'),
      include_archived: z
        .boolean()
        .optional()
        .describe('Include archived sessions (default false)'),
      list_scope: z
        .enum(['mine', 'shared', 'all'])
        .optional()
        .describe(
          'mine = owned only; shared = others’ shared sessions; all (default) = owned + shared'
        ),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default 50)'),
    },
    handler: async (args) => {
      const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
      if (args.repo_id != null) {
        if (!isRepoAllowed(allowedRepoIds, args.repo_id)) {
          return fail(`Repository ${args.repo_id} is not allowed for this integration.`);
        }
        const db = app.get('db');
        const linked = await db('user_repos')
          .where({ user_id: userId, repo_id: args.repo_id })
          .first();
        if (!linked)
          return fail(`Repository ${args.repo_id} not found or not linked to your account.`);
      }
      const db = app.get('db');
      const limit = args.limit ?? 50;
      let query = sessionsWithBuilderStatusQuery(db, SESSION_LIST_COLUMNS);
      query = applySessionSearchFilters(query, args, userId, {
        allowedRepoIds,
        callerIntegrationId: callerSession?.integration_id ?? null,
      });
      const sessions = await query
        .orderByRaw('CASE WHEN sessions.archived_at IS NOT NULL THEN 1 ELSE 0 END ASC')
        .orderBy('sessions.last_activity_at', 'desc')
        .limit(limit);
      return ok({ sessions, count: sessions.length });
    },
  };
}
