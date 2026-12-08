import { z } from 'zod';
import { closePR, getPRStatus, markPRReady, mergePR, reopenPR } from '../../github.js';
import { ok, fail } from '../lib/result.js';

function payload(action, session, pr_status, extra = {}) {
  return { action, pr_number: session.pr_number, pr_status, ...extra };
}

export function createPrActionTool(ctx) {
  const { getSession, getToken, requireGitHubApi, patchSession } = ctx;
  return {
    name: 'PrAction',
    description:
      "Change this session's linked GitHub pull request. Actions: merge (squash), ready (convert from draft), close, reopen. " +
      'Only when the user asked. Does not archive the session. Idempotent when the PR is already in the target state.',
    schema: {
      action: z
        .enum(['merge', 'ready', 'close', 'reopen'])
        .describe('merge, ready, close, or reopen'),
    },
    handler: async ({ action } = {}) => {
      const localErr = await requireGitHubApi();
      if (localErr) return localErr;
      const session = await getSession();
      if (!session?.pr_number) return fail('No pull request associated with this session.');
      const status = session.pr_status ?? 'open';
      try {
        if (action === 'ready') return await runReady(session, status, { getToken, patchSession });
        if (action === 'close') return await runClose(session, status, { getToken, patchSession });
        if (action === 'reopen')
          return await runReopen(session, status, { getToken, patchSession });
        if (action === 'merge') return await runMerge(session, status, { getToken, patchSession });
        return fail(`Unknown action: ${action}`);
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}

async function runReady(session, status, { getToken, patchSession }) {
  if (status === 'merged' || status === 'closed') {
    return fail('Cannot mark a closed or merged pull request ready for review.');
  }
  if (status !== 'draft') {
    return ok(payload('ready', session, 'open', { unchanged: true }));
  }
  await markPRReady(await getToken(), session.repo_full_name, session.pr_number);
  await patchSession({ pr_status: 'open' });
  return ok(payload('ready', session, 'open', { unchanged: false }));
}

async function runClose(session, status, { getToken, patchSession }) {
  if (status === 'merged') {
    return fail('Cannot close a merged pull request.');
  }
  if (status === 'closed') {
    return ok(payload('close', session, 'closed', { unchanged: true }));
  }
  await closePR(await getToken(), session.repo_full_name, session.pr_number);
  await patchSession({ pr_status: 'closed' });
  return ok(payload('close', session, 'closed', { unchanged: false }));
}

async function runReopen(session, status, { getToken, patchSession }) {
  if (status === 'merged') {
    return fail('Cannot reopen a merged pull request.');
  }
  if (status !== 'closed') {
    return ok(payload('reopen', session, status, { unchanged: true }));
  }
  const token = await getToken();
  await reopenPR(token, session.repo_full_name, session.pr_number);
  let pr_status = 'open';
  try {
    pr_status = await getPRStatus(token, session.repo_full_name, session.pr_number);
  } catch {
    pr_status = 'open';
  }
  await patchSession({ pr_status });
  return ok(payload('reopen', session, pr_status, { unchanged: false }));
}

async function runMerge(session, status, { getToken, patchSession }) {
  if (status === 'merged') {
    return ok(payload('merge', session, 'merged', { unchanged: true }));
  }
  if (status === 'closed') {
    return fail('Cannot merge a closed pull request.');
  }
  const token = await getToken();
  if (status === 'draft') {
    await markPRReady(token, session.repo_full_name, session.pr_number);
  }
  await mergePR(token, session.repo_full_name, session.pr_number);
  await patchSession({ pr_status: 'merged' });
  return ok(payload('merge', session, 'merged', { unchanged: false }));
}
