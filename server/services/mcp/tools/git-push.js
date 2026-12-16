import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { gitPush } from '../../github.js';
import { ok, fail } from '../lib/result.js';
import { parseAgentFixedPushBranches } from '../../../../shared/agent-fixed-push-branches.js';
import {
  gitPushRequiresApproval,
  resolveGitPushTargetBranch,
} from '../../../../shared/git-push-approval.js';
import { isTerminalPrStatus } from '../../../../shared/pr-status.js';

const GIT_PUSH_AWAITING_APPROVAL_INSTRUCTION =
  'The Push approval modal is open in the UI. This result does NOT mean the push succeeded — the user has not confirmed yet. ' +
  'Do not retry GitPush and do not push with shell git while approval is pending. ' +
  'End your turn immediately after this tool returns with no follow-up message (if required, say only that push approval was requested). ' +
  'Baguette will post the push outcome (success, rejection, or detailed error) as a new user message that starts your next turn when the user acts.';

export function createGitPushTool(ctx) {
  const {
    app,
    session,
    getSession,
    getRepo,
    getGitAuth,
    requireRemoteRepo,
    patchSession,
    absoluteSessionPath,
  } = ctx;
  return {
    name: 'GitPush',
    description:
      'Push the session work to origin. Not for a normal turn: Baguette already pushes and syncs the PR when auto-push is on. ' +
      'When the Push approval modal opens, end your turn immediately and do not retry or shell-push; Baguette posts the outcome as the next user message. ' +
      'Auto-push off, a different target branch, source_branch, or force asks for approval, except a non-force push to an agent fixed push branch (CurrentSessionInfo agent_fixed_push_branches) while auto-push is on. ' +
      'After an isolated subagent finishes, pass source_branch (its subagent_local_branch) and branch (the integration target). Always pass reason when approval is required.',
    schema: {
      branch: z
        .string()
        .optional()
        .describe(
          'Target branch on origin (defaults to the session remote branch). A different branch requires user approval unless it is listed in the repo agent fixed push branches (CurrentSessionInfo `agent_fixed_push_branches`).'
        ),
      source_branch: z
        .string()
        .optional()
        .describe(
          'Local git ref to push from instead of the session worktree HEAD (branch name, tag, or commit). You do not need to merge that ref into the session branch first — typical use: publish an isolated subagent branch (set to subagent_local_branch); refspec is source_branch:target. User approval is required unless the target branch is an agent fixed push branch for this repository.'
        ),
      force: z
        .enum(['lease', 'force'])
        .optional()
        .describe(
          '"lease" = --force-with-lease (safe after a rebase); "force" = --force (overwrites remote history). Both require user approval via the Push modal.'
        ),
      reason: z
        .string()
        .optional()
        .describe(
          'Short explanation of why this push is needed, shown to the user in the approval (e.g. "fast-forward development with the finished feature work").'
        ),
      create_new_pull_request: z
        .boolean()
        .optional()
        .describe(
          'When the session PR was merged or closed, set true to open a new pull request after pushing (via Push approval or automatic PR sync). Without this, push may succeed but PR sync is blocked.'
        ),
    },
    handler: async ({
      branch,
      source_branch: sourceBranch,
      force,
      reason,
      create_new_pull_request: createNewPullRequest,
    } = {}) => {
      const localErr = await requireRemoteRepo();
      if (localErr) return localErr;

      const freshSession = await getSession();
      const repo = await getRepo();
      const agentFixedPushBranches = parseAgentFixedPushBranches(repo);
      const sessionBranch = freshSession.remote_branch || freshSession.local_branch;
      const cleanedSourceBranch =
        typeof sourceBranch === 'string' && sourceBranch.trim() ? sourceBranch.trim() : null;
      const autoPushOff = !freshSession.auto_push;
      const cleanedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
      const targetBranch = resolveGitPushTargetBranch({ branch, sessionBranch });

      const needsApproval = gitPushRequiresApproval({
        force,
        branch,
        source_branch: sourceBranch,
        session: freshSession,
        agentFixedPushBranches,
      });

      const wantsCreateNewPr = createNewPullRequest === true;
      const storedMerged = freshSession?.pr_status === 'merged';
      const terminalPr = isTerminalPrStatus(freshSession?.pr_status);

      if (!needsApproval) {
        const pushOpts = {};
        if (targetBranch) pushOpts.branch = targetBranch;
        if (cleanedSourceBranch) pushOpts.sourceBranch = cleanedSourceBranch;

        let result;
        try {
          result = await gitPush(absoluteSessionPath, await getGitAuth(), pushOpts);
        } catch (err) {
          if (err.rejected) return fail(err.message);
          throw err;
        }
        const pushedToSessionBranch =
          targetBranch === sessionBranch ||
          targetBranch === freshSession.local_branch ||
          (!branch && !cleanedSourceBranch);
        if (pushedToSessionBranch) {
          await patchSession({ remote_branch: result.branch });
        }
        const shouldSyncPr =
          pushedToSessionBranch &&
          (wantsCreateNewPr ||
            (!storedMerged &&
              (freshSession?.pr_number ||
                freshSession?.label ||
                freshSession?.pr_description != null)));
        if (shouldSyncPr) {
          try {
            await app.service('sessions').push(
              {
                id: session.id,
                ...(wantsCreateNewPr ? { createNewPullRequest: true } : {}),
              },
              {
                provider: undefined,
                user: { id: freshSession.user_id },
                resolvedSession: await getSession(),
              }
            );
          } catch (err) {
            if (err?.data?.merged_pr && !wantsCreateNewPr) {
              return ok({
                ...result,
                merged_pr: true,
                warning: err.message,
                instruction:
                  'The session pull request is merged or closed. Call GitPush again with create_new_pull_request: true to open a new PR after pushing.',
              });
            }
            if (err.rejected) return fail(err.message);
            throw err;
          }
        } else if (pushedToSessionBranch && storedMerged && !wantsCreateNewPr) {
          return ok({
            ...result,
            merged_pr: true,
            warning:
              'Commits were pushed, but the session pull request is merged or closed. Call GitPush with create_new_pull_request: true to open a new PR.',
            instruction:
              'Call GitPush again with create_new_pull_request: true to push (if needed) and open a new pull request.',
          });
        }
        return ok(result);
      }

      const requestId = randomUUID();
      app.service('sessions').emit('push:request', {
        session_id: session.id,
        request_id: requestId,
        branch: targetBranch,
        source_branch: cleanedSourceBranch,
        force_mode: force || null,
        reason: cleanedReason,
        auto_push_off: autoPushOff,
        agent_request: true,
        ...(wantsCreateNewPr ? { create_new_pull_request: true } : {}),
        ...(terminalPr ? { pr_status: freshSession.pr_status } : {}),
      });
      return ok({
        message:
          'The Push approval has been opened in the UI. Do not retry and do not push with shell git — the push runs once the user confirms it.',
        approval_requested: true,
        status: 'awaiting_push_approval',
        instruction: GIT_PUSH_AWAITING_APPROVAL_INSTRUCTION,
        request_id: requestId,
        local_branch: sessionBranch || null,
        source_branch: cleanedSourceBranch,
        target_branch: targetBranch || null,
        force: force || null,
        reason: cleanedReason,
        auto_push_off: autoPushOff,
        ...(wantsCreateNewPr ? { create_new_pull_request: true } : {}),
        ...(terminalPr ? { merged_pr: true, pr_status: freshSession.pr_status } : {}),
      });
    },
  };
}
