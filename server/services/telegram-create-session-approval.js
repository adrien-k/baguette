/**
 * Interactive Telegram inline-keyboard support for `CreateSession` approvals.
 *
 * Renders pending `CreateSession` approval details with Approve / Reject
 * inline buttons and resolves `callback_query` clicks via `applyCreateSessionApproval`.
 */
import logger from '../logger.js';
import { applyCreateSessionApproval } from './create-session-approval.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

const CALLBACK_PREFIX = 'cs';
const MAX_PENDING_APPROVALS = 500;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingApprovals = new Map();

export function resetTelegramCreateSessionApprovalStateForTests() {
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

export function parseCreateSessionCallbackData(data) {
  if (typeof data !== 'string') return null;
  const match = /^cs:([^:]+):(approve|reject)$/.exec(data.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function truncatePrompt(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function formatCreateSessionApprovalText(data, sessionUrl) {
  const lines = ['CreateSession approval requested', ''];
  if (data.is_global) {
    lines.push('• Type: Global session');
  } else {
    const repo = data.repo_full_name || 'unknown repo';
    const base = data.base_branch ? ` (base: ${data.base_branch})` : '';
    lines.push(`• Repo: ${repo}${base}`);
  }
  if (data.branch_name) {
    lines.push(`• Branch: ${data.branch_name}`);
  }
  if (data.agent_sdk || data.model) {
    const modelStr = [data.agent_sdk, data.model].filter(Boolean).join(' / ');
    lines.push(`• Model: ${modelStr}`);
  }
  const promptPreview = truncatePrompt(data.initial_prompt);
  if (promptPreview) {
    lines.push(`• Prompt: ${promptPreview}`);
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
        { text: '✅ Approve', callback_data: `${CALLBACK_PREFIX}:${promptId}:approve` },
        { text: '❌ Reject', callback_data: `${CALLBACK_PREFIX}:${promptId}:reject` },
      ],
    ],
  };
}

/**
 * Sends a `CreateSession` approval card to Telegram with Approve / Reject
 * inline buttons and registers it for `callback_query` resolution.
 */
export async function sendCreateSessionApprovalToTelegram(
  target,
  { sessionId, userId, toolCallRowId, data, sessionUrl } = {}
) {
  if (!data?.request_id) return false;
  prunePendingApprovals();

  const promptId = toolCallRowId != null ? String(toolCallRowId) : `cs${nextFallbackPromptId++}`;
  const text = formatCreateSessionApprovalText(data, sessionUrl);
  const replyMarkup = buildApprovalKeyboard(promptId);

  pendingApprovals.set(promptId, {
    promptId,
    sessionId,
    userId,
    requestId: data.request_id,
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

/**
 * Handles a Telegram `callback_query` for a `CreateSession` approval button.
 * Returns `null` if the callback data does not belong to `CreateSession`.
 */
export async function handleCreateSessionCallbackQuery(
  app,
  integration,
  callbackQuery,
  owner,
  baseUrl
) {
  const parsed = parseCreateSessionCallbackData(callbackQuery?.data);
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
        'Failed to answer Telegram CreateSession callback query'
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
  const result = await applyCreateSessionApproval(app, session, {
    requestId: entry.requestId,
    decision,
  });

  let statusLine = '✓ Approved';
  if (result.approval_outcome === 'created') {
    statusLine =
      result.session_id != null ? `✓ Approved (Session #${result.session_id})` : '✓ Approved';
    await answerCb('Session approved');
  } else if (result.approval_outcome === 'canceled') {
    statusLine = '✗ Rejected';
    await answerCb('Session rejected');
  } else {
    statusLine = `⚠️ Failed: ${result.error_message || 'Unknown error'}`;
    await answerCb(result.error_message || 'Failed to create session', true);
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
    action: 'create_session_resolved',
    session_id: entry.sessionId,
    request_id: entry.requestId,
    approval_outcome: result.approval_outcome,
    created_session_id: result.session_id ?? null,
  };
}
