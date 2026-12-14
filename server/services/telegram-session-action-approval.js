/**
 * Interactive Telegram inline-keyboard support for CreateAgentMessage /
 * CreateSessionMessage cross-session approvals.
 */
import logger from '../logger.js';
import { resolveMcpActionApproval } from './session-action-approval.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

const CALLBACK_PREFIX = 'sa';
const MAX_PENDING_APPROVALS = 500;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingApprovals = new Map();

export function resetTelegramSessionActionApprovalStateForTests() {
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

export function parseSessionActionCallbackData(data) {
  if (typeof data !== 'string') return null;
  const match = /^sa:([^:]+):(accept|deny)$/.exec(data.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function truncateLine(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function formatSessionActionApprovalText(data, tool, sessionUrl) {
  const lines = [`${tool} approval requested`, ''];
  const summary = truncateLine(data.summary);
  if (summary) {
    lines.push(`• Action: ${summary}`);
  }
  if (data.target_session_id != null) {
    const label =
      typeof data.target_session_label === 'string' && data.target_session_label.trim()
        ? ` (${data.target_session_label.trim()})`
        : '';
    lines.push(`• Target session: #${data.target_session_id}${label}`);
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
        { text: '✅ Accept', callback_data: `${CALLBACK_PREFIX}:${promptId}:accept` },
        { text: '❌ Deny', callback_data: `${CALLBACK_PREFIX}:${promptId}:deny` },
      ],
    ],
  };
}

export async function sendSessionActionApprovalToTelegram(
  target,
  { sessionId, userId, toolCallRowId, data, tool, sessionUrl } = {}
) {
  if (!data?.request_id || !tool) return false;
  prunePendingApprovals();

  const promptId = toolCallRowId != null ? String(toolCallRowId) : `sa${nextFallbackPromptId++}`;
  const text = formatSessionActionApprovalText(data, tool, sessionUrl);
  const replyMarkup = buildApprovalKeyboard(promptId);

  pendingApprovals.set(promptId, {
    promptId,
    sessionId,
    userId,
    requestId: data.request_id,
    tool,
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

export async function handleSessionActionCallbackQuery(
  app,
  integration,
  callbackQuery,
  owner,
  baseUrl
) {
  const parsed = parseSessionActionCallbackData(callbackQuery?.data);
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
        'Failed to answer Telegram session-action callback query'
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

  entry.resolved = true;
  let result;
  try {
    result = await resolveMcpActionApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
  } catch (err) {
    const errMsg = err?.message || 'Failed to resolve action';
    await answerCb(errMsg, true);
    if (chatId != null && messageId != null) {
      await updateResolvedApprovalMessage(integration.token, {
        chatId,
        messageId,
        baseText: entry.baseText,
        statusLine: `⚠️ Failed: ${errMsg}`,
        baseUrl,
      });
    }
    return {
      action: 'session_action_resolved',
      session_id: entry.sessionId,
      approval_outcome: 'failed',
    };
  }

  const outcome = result?.outcome;
  let statusLine = '✓ Accepted';
  if (result?.patched === false) {
    statusLine = `✓ Already resolved (${outcome})`;
    await answerCb('Already resolved');
  } else if (outcome === 'approved') {
    statusLine = '✓ Accepted';
    await answerCb('Action accepted');
  } else if (outcome === 'denied') {
    statusLine = '✗ Denied';
    await answerCb('Action denied');
  } else if (outcome === 'failed') {
    const errMsg = result?.error || 'Action execution failed';
    statusLine = `⚠️ Failed: ${errMsg}`;
    await answerCb(errMsg, true);
  } else {
    statusLine = `⚠️ ${outcome || 'Unknown outcome'}`;
    await answerCb('Resolved');
  }

  if (chatId != null && messageId != null) {
    await updateResolvedApprovalMessage(integration.token, {
      chatId,
      messageId,
      baseText: entry.baseText,
      statusLine,
      baseUrl,
    });
  }

  return {
    action: 'session_action_resolved',
    session_id: entry.sessionId,
    request_id: entry.requestId,
    tool: entry.tool,
    approval_outcome: outcome,
  };
}
