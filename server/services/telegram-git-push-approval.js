/**
 * Interactive Telegram inline-keyboard support for GitPush approvals.
 */
import logger from '../logger.js';
import { readGitPushApprovalOutcome } from './git-push-approval-persistence.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

const CALLBACK_PREFIX = 'gp';
const MAX_PENDING_APPROVALS = 500;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingApprovals = new Map();

export function resetTelegramGitPushApprovalStateForTests() {
  pendingApprovals.clear();
  nextFallbackPromptId = 1;
}

function prunePendingApprovals() {
  const now = Date.now();
  for (const [key, entry] of pendingApprovals) {
    if (now - entry.createdAt > APPROVAL_TTL_MS) {
      pendingApprovals.delete(key);
    }
  }
  while (pendingApprovals.size >= MAX_PENDING_APPROVALS) {
    const oldest = pendingApprovals.keys().next().value;
    if (oldest === undefined) break;
    pendingApprovals.delete(oldest);
  }
}

export function parseGitPushCallbackData(data) {
  if (typeof data !== 'string') return null;
  const match = /^gp:([^:]+):(approve|reject)$/.exec(data.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function truncateLine(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function formatGitPushApprovalText(data, sessionUrl) {
  const lines = ['GitPush approval requested', ''];
  const target = data.target_branch || data.local_branch;
  if (target) {
    lines.push(`• Target: origin/${target}`);
  }
  if (data.source_branch) {
    lines.push(`• Source ref: ${data.source_branch}`);
  }
  if (data.force === 'force') {
    lines.push('• Mode: force push (--force)');
  } else if (data.force === 'lease') {
    lines.push('• Mode: force-with-lease');
  }
  if (data.auto_push_off) {
    lines.push('• Auto-push is off for this session');
  }
  if (data.create_new_pull_request) {
    lines.push('• Will open a new pull request after push');
  }
  if (data.merged_pr && data.pr_status) {
    lines.push(`• Linked PR is ${data.pr_status}`);
  }
  const reason = truncateLine(data.reason);
  if (reason) {
    lines.push(`• Reason: ${reason}`);
  }
  if (sessionUrl) {
    lines.push('', sessionUrl);
  }
  return lines.join('\n');
}

function buildApprovalKeyboard(promptId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ Approve push', callback_data: `${CALLBACK_PREFIX}:${promptId}:approve` },
        { text: '❌ Reject', callback_data: `${CALLBACK_PREFIX}:${promptId}:reject` },
      ],
    ],
  };
}

export async function sendGitPushApprovalToTelegram(
  target,
  { sessionId, userId, toolCallRowId, data, sessionUrl } = {}
) {
  if (!data?.request_id) return false;
  prunePendingApprovals();

  const promptId = toolCallRowId != null ? String(toolCallRowId) : `gp${nextFallbackPromptId++}`;
  const text = formatGitPushApprovalText(data, sessionUrl);
  const replyMarkup = buildApprovalKeyboard(promptId);

  pendingApprovals.set(promptId, {
    promptId,
    sessionId,
    userId,
    requestId: data.request_id,
    pushData: data,
    baseText: text,
    resolved: false,
    createdAt: Date.now(),
  });

  await sendMessage(target.token, {
    chatId: target.chatId,
    text,
    messageThreadId: target.messageThreadId,
    replyMarkup,
    baseUrl: target.baseUrl,
  });

  return true;
}

async function updateResolvedApprovalMessage(
  token,
  { chatId, messageId, baseText, statusLine, baseUrl }
) {
  if (messageId == null) return;
  const updatedText = `${baseText}\n\n${statusLine}`;
  try {
    await editMessageText(token, {
      chatId,
      messageId,
      text: updatedText,
      replyMarkup: { inline_keyboard: [] },
      baseUrl,
    });
  } catch {
    await editMessageReplyMarkup(token, {
      chatId,
      messageId,
      replyMarkup: { inline_keyboard: [] },
      baseUrl,
    }).catch(() => {});
  }
}

export async function handleGitPushCallbackQuery(app, integration, callbackQuery, owner, baseUrl) {
  const parsed = parseGitPushCallbackData(callbackQuery?.data);
  if (!parsed) return null;

  const { promptId, decision } = parsed;
  const entry = pendingApprovals.get(promptId);
  const callbackQueryId = callbackQuery.id;
  const msg = callbackQuery.message;
  const chatId = msg?.chat?.id != null ? String(msg.chat.id) : null;
  const messageId = msg?.message_id ?? null;

  const answerCb = (text, showAlert = false) =>
    answerCallbackQuery(integration.token, {
      callbackQueryId,
      text,
      showAlert,
      baseUrl,
    }).catch((err) => {
      logger.warn(
        { integrationId: integration.id, callbackQueryId, err: err?.message },
        'Failed to answer Telegram GitPush callback query'
      );
    });

  if (!entry || entry.resolved) {
    await answerCb('This approval request has already been resolved or expired.');
    return { action: 'ignored', reason: 'expired_callback' };
  }

  if (entry.userId != null && owner?.id !== entry.userId) {
    await answerCb('You are not authorized to resolve this approval.', true);
    return { action: 'ignored', reason: 'unauthorized_user' };
  }

  const db = app.get('db');
  const session = await db('sessions').where({ id: entry.sessionId }).first();
  if (!session) {
    entry.resolved = true;
    await answerCb('Session no longer exists.', true);
    return { action: 'ignored', reason: 'missing_session' };
  }

  const existingOutcome = await readGitPushApprovalOutcome(db, session.id, entry.requestId);
  if (existingOutcome) {
    entry.resolved = true;
    await answerCb('Already resolved');
    if (chatId != null && messageId != null) {
      await updateResolvedApprovalMessage(integration.token, {
        chatId,
        messageId,
        baseText: entry.baseText,
        statusLine: `✓ Already resolved (${existingOutcome})`,
        baseUrl,
      });
    }
    return {
      action: 'git_push_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: existingOutcome,
    };
  }

  entry.resolved = true;
  const sessionsService = app.service('sessions');
  const userCtx = { provider: undefined, user: { id: session.user_id } };
  const pushData = entry.pushData ?? {};

  if (decision === 'reject') {
    try {
      await sessionsService.recordGitPushApprovalOutcome(
        {
          id: session.id,
          request_id: entry.requestId,
          outcome: 'canceled',
        },
        userCtx
      );
    } catch (err) {
      const errMsg = err?.message || 'Failed to record push rejection';
      await answerCb(errMsg, true);
      return {
        action: 'git_push_resolved',
        session_id: entry.sessionId,
        approval_outcome: 'failed',
      };
    }
    await answerCb('Push rejected');
    if (chatId != null && messageId != null) {
      await updateResolvedApprovalMessage(integration.token, {
        chatId,
        messageId,
        baseText: entry.baseText,
        statusLine: '✗ Rejected',
        baseUrl,
      });
    }
    return {
      action: 'git_push_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: 'canceled',
    };
  }

  const terminalPr = pushData.merged_pr === true;
  const createNewPullRequest = pushData.create_new_pull_request === true;
  let syncPr = false;
  if (terminalPr && createNewPullRequest) {
    syncPr = true;
  }

  try {
    await sessionsService.push(
      {
        id: session.id,
        request_id: entry.requestId,
        forceMode: pushData.force || null,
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
    await answerCb(errMsg, true);
    if (chatId != null && messageId != null) {
      await updateResolvedApprovalMessage(integration.token, {
        chatId,
        messageId,
        baseText: entry.baseText,
        statusLine: `⚠️ Push failed: ${errMsg}`,
        baseUrl,
      });
    }
    return {
      action: 'git_push_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: 'failed',
    };
  }

  await answerCb('Push approved');
  if (chatId != null && messageId != null) {
    await updateResolvedApprovalMessage(integration.token, {
      chatId,
      messageId,
      baseText: entry.baseText,
      statusLine: '✓ Push completed',
      baseUrl,
    });
  }

  return {
    action: 'git_push_resolved',
    session_id: entry.sessionId,
    request_id: entry.requestId,
    approval_outcome: 'pushed',
  };
}
