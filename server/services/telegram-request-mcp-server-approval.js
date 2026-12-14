/**
 * Interactive Telegram inline-keyboard support for `RequestMcpServer` approvals.
 */
import logger from '../logger.js';
import { applyRequestMcpServerApproval } from './request-mcp-server-approval.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

const CALLBACK_PREFIX = 'rms';
const MAX_PENDING_APPROVALS = 500;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingApprovals = new Map();

export function resetTelegramRequestMcpServerApprovalStateForTests() {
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

export function parseRequestMcpServerCallbackData(data) {
  if (typeof data !== 'string') return null;
  const match = /^rms:([^:]+):(approve|reject)$/.exec(data.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function truncateLine(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function formatRequestMcpServerApprovalText(data, sessionUrl) {
  const lines = ['RequestMcpServer approval requested', ''];
  const name = data.name || 'MCP server';
  lines.push(`• Server: ${name}`);
  if (data.transport) {
    lines.push(`• Transport: ${data.transport}`);
  }
  if (data.url) {
    lines.push(`• URL: ${data.url}`);
  }
  if (data.description) {
    lines.push(`• Description: ${truncateLine(data.description, 160)}`);
  }
  const reason = truncateLine(data.reason);
  if (reason) {
    lines.push(`• Reason: ${reason}`);
  }
  if (data.transport === 'sse' || data.pi_note) {
    lines.push('• Note: Pi sessions skip SSE servers; Claude and Cursor still attach them.');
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

export async function sendRequestMcpServerApprovalToTelegram(
  target,
  { sessionId, userId, toolCallRowId, data, sessionUrl } = {}
) {
  if (!data?.request_id) return false;
  prunePendingApprovals();

  const promptId = toolCallRowId != null ? String(toolCallRowId) : `rms${nextFallbackPromptId++}`;
  const text = formatRequestMcpServerApprovalText(data, sessionUrl);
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

export async function handleRequestMcpServerCallbackQuery(
  app,
  integration,
  callbackQuery,
  owner,
  baseUrl
) {
  const parsed = parseRequestMcpServerCallbackData(callbackQuery?.data);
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
        'Failed to answer Telegram RequestMcpServer callback query'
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
    result = await applyRequestMcpServerApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
  } catch (err) {
    const errMsg = err?.message || 'Failed to attach MCP server';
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
      action: 'request_mcp_server_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: 'failed',
    };
  }

  let statusLine = '✓ Approved';
  if (result.approval_outcome === 'approved') {
    const serverName = result.name ? ` (${result.name})` : '';
    statusLine = `✓ Approved${serverName} — attaches on the next turn`;
    await answerCb('MCP server approved');
  } else if (result.approval_outcome === 'rejected') {
    statusLine = '✗ Rejected';
    await answerCb('MCP server rejected');
  } else if (result.already) {
    statusLine = `✓ Already resolved (${result.approval_outcome})`;
    await answerCb('Already resolved');
  } else {
    statusLine = `⚠️ ${result.approval_outcome || 'Unknown outcome'}`;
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
    action: 'request_mcp_server_resolved',
    session_id: entry.sessionId,
    request_id: entry.requestId,
    approval_outcome: result.approval_outcome,
  };
}
