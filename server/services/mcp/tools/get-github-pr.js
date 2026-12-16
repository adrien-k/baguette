import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { resolveTargetSession } from '../lib/session-resolution.js';
import { readPrForSession } from '../lib/pr-read.js';
import { isGlobalSession } from '../../../../shared/session-scope.js';

export function createGetGithubPrTool(ctx) {
  const { app, userId, callerSession } = ctx;
  return {
    name: 'GetGithubPr',
    description:
      'Get pull request info for a repo session: URL, number, branch, title, Baguette-managed description, and full GitHub PR fields (labels, draft, timestamps, raw body) when the API is available. ' +
      "Omit pr_number to read the session's linked PR; pass pr_number to read any PR on the session repo. " +
      'When running inside a repo session, omit session_id to read the current session. ' +
      'From a global session or when triaging another session, pass session_id (from GetSession or SearchSessions). ' +
      'Does not apply to global sessions.',
    schema: {
      session_id: z.number().int().optional().describe('Target repo session id'),
      pr_number: z.coerce
        .number()
        .int()
        .positive()
        .optional()
        .describe('Pull request number on the session repo (coerced from string)'),
    },
    handler: async ({ session_id, pr_number }) => {
      const session = await resolveTargetSession(
        app,
        session_id,
        userId,
        callerSession,
        ctx.getAllowedRepoIds
      );
      if (!session) {
        return fail('Session not found. Provide session_id.');
      }
      if (isGlobalSession(session)) {
        return fail('Global sessions do not have pull requests.');
      }
      return ok(await readPrForSession(app, session, { prNumber: pr_number }));
    },
  };
}
