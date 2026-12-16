/**
 * Interactive Telegram inline-keyboard support for GitPush approvals.
 */
import { readGitPushApprovalOutcome } from './git-push-approval-persistence.js';
import { truncatePromptText } from './messaging/pending-prompt-store.js';
import { createTelegramApprovalHandler } from './telegram-approval-factory.js';

function formatGitPushApprovalText(data, sessionUrl) {
  const lines = ['GitPush approval requested', ''];
  const target = data.target_branch || data.local_branch;
  if (target) lines.push(`• Target: origin/${target}`);
  if (data.source_branch) lines.push(`• Source ref: ${data.source_branch}`);
  if (data.force === 'force') lines.push('• Mode: force push (--force)');
  else if (data.force === 'lease') lines.push('• Mode: force-with-lease');
  if (data.auto_push_off) lines.push('• Auto-push is off for this session');
  if (data.create_new_pull_request) lines.push('• Will open a new pull request after push');
  if (data.merged_pr && data.pr_status) lines.push(`• Linked PR is ${data.pr_status}`);
  const reason = truncatePromptText(data.reason);
  if (reason) lines.push(`• Reason: ${reason}`);
  if (sessionUrl) lines.push('', sessionUrl);
  return lines.join('\n');
}

function pushFailure(
  entry,
  message,
  { requestId = false, statusLine, skipMessageUpdate = false } = {}
) {
  const err = new Error(message);
  err.statusLine = statusLine;
  err.skipMessageUpdate = skipMessageUpdate;
  err.failureResult = {
    action: 'git_push_resolved',
    session_id: entry.sessionId,
    approval_outcome: 'failed',
    ...(requestId ? { request_id: entry.requestId } : {}),
  };
  return err;
}

const handler = createTelegramApprovalHandler({
  callbackPrefix: 'gp',
  idPrefix: 'gp',
  decisions: ['approve', 'reject'],
  buttons: [
    { decision: 'approve', text: '✅ Approve push' },
    { decision: 'reject', text: '❌ Reject' },
  ],
  logLabel: 'GitPush',
  formatText: formatGitPushApprovalText,
  entryExtras: (payload) => ({ pushData: payload.data }),
  defaultError: 'Push failed',
  async resolve({ app, session, entry, decision }) {
    const db = app.get('db');
    const existingOutcome = await readGitPushApprovalOutcome(db, session.id, entry.requestId);
    if (existingOutcome) {
      return {
        answerText: 'Already resolved',
        statusLine: `✓ Already resolved (${existingOutcome})`,
        result: {
          action: 'git_push_resolved',
          session_id: entry.sessionId,
          request_id: entry.requestId,
          approval_outcome: existingOutcome,
        },
      };
    }

    const sessionsService = app.service('sessions');
    const userCtx = { provider: undefined, user: { id: session.user_id } };
    const pushData = entry.pushData ?? {};

    if (decision === 'reject') {
      try {
        await sessionsService.recordGitPushApprovalOutcome(
          { id: session.id, request_id: entry.requestId, outcome: 'canceled' },
          userCtx
        );
      } catch (err) {
        throw pushFailure(entry, err?.message || 'Failed to record push rejection', {
          skipMessageUpdate: true,
        });
      }
      return {
        answerText: 'Push rejected',
        statusLine: '✗ Rejected',
        result: {
          action: 'git_push_resolved',
          session_id: entry.sessionId,
          request_id: entry.requestId,
          approval_outcome: 'canceled',
        },
      };
    }

    const terminalPr = pushData.merged_pr === true;
    const createNewPullRequest = pushData.create_new_pull_request === true;
    let syncPr = false;
    if (terminalPr && createNewPullRequest) syncPr = true;

    try {
      await sessionsService.push(
        {
          id: session.id,
          request_id: entry.requestId,
          force_mode: pushData.force || null,
          branch: pushData.target_branch || null,
          ...(pushData.source_branch ? { source_branch: pushData.source_branch } : {}),
          createPr: false,
          ...(syncPr ? { syncPr: true } : { syncPr: false }),
          ...(createNewPullRequest ? { createNewPullRequest: true } : {}),
        },
        userCtx
      );
    } catch (err) {
      const errMsg = err?.message || 'Push failed';
      throw pushFailure(entry, errMsg, {
        requestId: true,
        statusLine: `⚠️ Push failed: ${errMsg}`,
      });
    }

    return {
      answerText: 'Push approved',
      statusLine: '✓ Push completed',
      result: {
        action: 'git_push_resolved',
        session_id: entry.sessionId,
        request_id: entry.requestId,
        approval_outcome: 'pushed',
      },
    };
  },
  failureResult(entry) {
    return {
      action: 'git_push_resolved',
      session_id: entry.sessionId,
      approval_outcome: 'failed',
    };
  },
});

export const parseGitPushCallbackData = handler.parseCallbackData;
export const resetTelegramGitPushApprovalStateForTests = handler.resetForTests;
export const sendGitPushApprovalToTelegram = handler.send;
export const handleGitPushCallbackQuery = handler.handle;
