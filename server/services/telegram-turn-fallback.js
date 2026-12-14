/**
 * Telegram delivery & typing-indicator notifier.
 *
 * - Keeps Telegram's `typing` chat action active while a primary builder turn
 *   is running in a Telegram-linked session so the bot looks like it is
 *   thinking/working.
 * - Forwards assistant messages to Telegram as they are finalized during the
 *   turn (`handleTelegramAssistantMessage`), and falls back at turn end
 *   (`handleTelegramTurnTerminal`) for any unsent final reply, question prompt,
 *   failure notice, or interactive approval cards (see `shared/telegram-interactive-approvals.js`).
 */
import logger from '../logger.js';
import { PUBLIC_HOST } from '../config.js';
import {
  closeForumTopic,
  editForumTopic,
  reopenForumTopic,
  sendChatAction,
  sendMessage,
} from './telegram.js';
import { markdownToPlainText } from './telegram-format.js';
import { lastPersistedAgentError, normalizeAgentErrorMessage } from './agent-error-message.js';
import { baguetteMcpShortName } from '../../shared/baguette-mcp-tool-names.js';
import {
  resetTelegramAskUserStateForTests,
  sendAskUserQuestionsToTelegram,
} from './telegram-ask-user.js';
import {
  resetTelegramCreateSessionApprovalStateForTests,
  sendCreateSessionApprovalToTelegram,
} from './telegram-create-session-approval.js';
import {
  extractPendingMcpToolApproval,
  extractPendingSessionActionApproval,
} from '../../shared/telegram-interactive-approvals.js';
import {
  resetTelegramGitPushApprovalStateForTests,
  sendGitPushApprovalToTelegram,
} from './telegram-git-push-approval.js';
import {
  resetTelegramRequestMcpServerApprovalStateForTests,
  sendRequestMcpServerApprovalToTelegram,
} from './telegram-request-mcp-server-approval.js';
import {
  resetTelegramSessionActionApprovalStateForTests,
  sendSessionActionApprovalToTelegram,
} from './telegram-session-action-approval.js';
import {
  isTelegramMcpSendMode,
  resolveTelegramOutboundSendMode,
} from './telegram-outbound-send-mode.js';

const TERMINAL_FALLBACK_STATUSES = new Set(['completed', 'failed', 'approval']);
const TYPING_INTERVAL_MS = 4000;
const TYPING_MAX_DURATION_MS = 30 * 60 * 1000;
const MAX_TRACKED_SENT_IDS = 2000;

/** @type {Set<string>} */
const sentMessageKeys = new Set();

/** @type {Map<number, { timer: ReturnType<typeof setInterval>, target: object, startedAt: number }>} */
const activeTypingSessions = new Map();

function sentKey(sessionId, messageRowId) {
  return `${sessionId}:${messageRowId}`;
}

function recordSentMessageId(sessionId, id) {
  if (sessionId == null || id == null) return;
  const key = sentKey(sessionId, id);
  sentMessageKeys.add(key);
  if (sentMessageKeys.size > MAX_TRACKED_SENT_IDS) {
    const oldest = sentMessageKeys.values().next().value;
    if (oldest !== undefined) sentMessageKeys.delete(oldest);
  }
}

export function resetTelegramDeliveryStateForTests() {
  sentMessageKeys.clear();
  for (const entry of activeTypingSessions.values()) {
    clearInterval(entry.timer);
  }
  activeTypingSessions.clear();
  resetTelegramAskUserStateForTests();
  resetTelegramCreateSessionApprovalStateForTests();
  resetTelegramRequestMcpServerApprovalStateForTests();
  resetTelegramGitPushApprovalStateForTests();
  resetTelegramSessionActionApprovalStateForTests();
}

function integrationSessionUrl(integrationId, sessionId) {
  const host = PUBLIC_HOST.replace(/\/+$/, '');
  return `${host}/integrations/${integrationId}/sessions/${sessionId}`;
}

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function isPrimaryBuilder(agentRow) {
  if (!agentRow?.id || !agentRow.session_id || !agentRow.is_primary) return false;
  if (agentRow.agent_type && agentRow.agent_type !== 'builder') return false;
  return true;
}

async function resolveTelegramTarget(app, session, { allowArchived = false } = {}) {
  if (!session?.integration_id || (!allowArchived && session.archived_at)) return null;

  let integrationsService;
  try {
    integrationsService = app.service('integrations');
  } catch {
    return null;
  }
  if (!integrationsService) return null;

  let integration;
  try {
    integration = await integrationsService.get(session.integration_id, {});
  } catch {
    return null;
  }
  if (
    !integration ||
    integration.type !== 'telegram' ||
    !integration.enabled ||
    !integration.token
  ) {
    return null;
  }

  const context = parseJsonObject(session.integration_context_json);
  const chatId = context?.chat_id != null ? String(context.chat_id).trim() : '';
  if (!chatId) return null;

  return {
    integration,
    token: integration.token,
    chatId,
    messageThreadId: context?.message_thread_id ?? undefined,
    baseUrl: integration.config?.api_base_url ?? undefined,
  };
}

function isAskUserQuestionsToolName(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (trimmed === 'AskUserQuestions' || trimmed === 'mcp_baguette_AskUserQuestions') {
    return true;
  }
  return baguetteMcpShortName(trimmed) === 'AskUserQuestions';
}

function extractTextFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return null;
  const text = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n\n')
    .trim();
  return text || null;
}

function extractAssistantTextFromRow(row) {
  const parsed = parseJsonObject(row?.message_json);
  if (!parsed) return null;

  if (Array.isArray(parsed.blocks)) {
    const fromBlocks = extractTextFromBlocks(parsed.blocks);
    if (fromBlocks) return fromBlocks;
  }

  const content = parsed.message?.content ?? parsed.content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    return trimmed || null;
  }
  if (Array.isArray(content)) {
    return extractTextFromBlocks(content);
  }
  return null;
}

function extractLastAssistantEntry(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    if (row?.type !== 'assistant') continue;
    const text = extractAssistantTextFromRow(row);
    if (text) return { row, text };
  }
  return null;
}

function extractAskUserQuestionsPayload(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    const parsed = parseJsonObject(row?.message_json);
    if (!parsed) continue;
    const isToolCall = row?.type === 'tool_call' || parsed.type === 'tool_call';
    if (!isToolCall) continue;
    if (parsed.kind !== 'ask_user' && !isAskUserQuestionsToolName(parsed.name)) continue;

    const questions = parsed.args?.questions ?? parsed.result?.data?.questions;
    if (Array.isArray(questions) && questions.length > 0) {
      return { rowId: row?.id ?? null, questions };
    }
  }
  return null;
}

function extractCreateSessionApprovalPayload(messages) {
  return extractPendingMcpToolApproval(messages, 'CreateSession');
}

async function loadTurnMessages(db, sessionId, agentId, turnId) {
  let query = db('session_messages').where({ session_id: sessionId, agent_id: agentId });
  if (turnId != null) {
    query = query.where({ turn_id: turnId });
  }
  return query.orderBy('id', 'asc');
}

function fireTypingAction(target) {
  void sendChatAction(target.token, {
    chatId: target.chatId,
    action: 'typing',
    messageThreadId: target.messageThreadId,
    baseUrl: target.baseUrl,
  });
}

/**
 * Starts (or refreshes) a periodic Telegram `typing` chat action heartbeat
 * while a primary builder agent turn is running.
 */
export async function startTelegramTyping(app, agentRow, session = null) {
  if (!isPrimaryBuilder(agentRow)) return;
  const sessionId = Number(agentRow.session_id);
  const db = app.get('db');
  const resolvedSession = session ?? (await db('sessions').where({ id: sessionId }).first());
  const target = await resolveTelegramTarget(app, resolvedSession);
  if (!target) return;

  stopTelegramTyping(sessionId);

  const startedAt = Date.now();
  fireTypingAction(target);

  const timer = setInterval(() => {
    if (Date.now() - startedAt > TYPING_MAX_DURATION_MS) {
      stopTelegramTyping(sessionId);
      return;
    }
    fireTypingAction(target);
  }, TYPING_INTERVAL_MS);
  timer.unref?.();

  activeTypingSessions.set(sessionId, { timer, target, startedAt });
}

/**
 * Stops the periodic Telegram `typing` chat action heartbeat for a session.
 */
export function stopTelegramTyping(sessionId) {
  if (sessionId == null) return;
  const key = Number(sessionId);
  const entry = activeTypingSessions.get(key);
  if (!entry) return;
  clearInterval(entry.timer);
  activeTypingSessions.delete(key);
}

/**
 * Forwards a finalized assistant message block to Telegram as it arrives during
 * a running turn, and re-triggers the typing indicator if the turn is still active.
 */
export async function handleTelegramAssistantMessage(
  app,
  session,
  agentRow,
  messageRowId,
  payload
) {
  if (!isPrimaryBuilder(agentRow)) return;
  if (!session?.integration_id || session.archived_at) return;
  if (messageRowId != null && sentMessageKeys.has(sentKey(session.id, messageRowId))) return;

  const sendMode = await resolveTelegramOutboundSendMode({ app, session });
  if (isTelegramMcpSendMode(sendMode)) return;

  const rawText = extractTextFromBlocks(payload?.blocks);
  const plainText = rawText ? markdownToPlainText(rawText) : '';
  if (!plainText) return;

  const target = await resolveTelegramTarget(app, session);
  if (!target) return;

  recordSentMessageId(session.id, messageRowId);
  try {
    await sendMessage(target.token, {
      chatId: target.chatId,
      text: plainText,
      messageThreadId: target.messageThreadId,
      baseUrl: target.baseUrl,
    });
  } catch (err) {
    if (messageRowId != null) sentMessageKeys.delete(sentKey(session.id, messageRowId));
    logger.warn(
      { sessionId: session.id, messageRowId, err: err?.message },
      'Failed to stream assistant message to Telegram'
    );
    return;
  }

  // Telegram clears the typing indicator whenever sendMessage completes; re-trigger
  // it immediately if the turn is still running so the bot keeps looking busy.
  const active = activeTypingSessions.get(Number(session.id));
  if (active) {
    fireTypingAction(active.target);
  }
}

/**
 * Stops typing and delivers any remaining turn-end Telegram notification when
 * a primary builder turn reaches a terminal state.
 *
 * @param {import('feathers').Application} app
 * @param {object} agentRow
 * @param {number} _userId
 * @param {{ status?: string, error_message?: unknown, active_turn_id?: number | null }} [opts]
 */
export async function handleTelegramTurnTerminal(
  app,
  agentRow,
  _userId,
  { status, error_message, active_turn_id } = {}
) {
  if (agentRow?.session_id != null && isPrimaryBuilder(agentRow)) {
    stopTelegramTyping(agentRow.session_id);
  }
  if (!isPrimaryBuilder(agentRow)) return;
  if (!TERMINAL_FALLBACK_STATUSES.has(status)) return;

  const db = app.get('db');
  const session = await db('sessions').where({ id: agentRow.session_id }).first();
  const target = await resolveTelegramTarget(app, session);
  if (!target) return;

  const turnId = active_turn_id ?? agentRow.active_turn_id ?? null;
  const messages = await loadTurnMessages(db, agentRow.session_id, agentRow.id, turnId);
  const lastAssistant = extractLastAssistantEntry(messages);
  const lastAlreadySent =
    lastAssistant?.row?.id != null &&
    sentMessageKeys.has(sentKey(session.id, lastAssistant.row.id));

  const sessionUrl = integrationSessionUrl(target.integration.id, session.id);
  const mcpSend = isTelegramMcpSendMode(await resolveTelegramOutboundSendMode({ app, session }));
  let replyText = null;

  if (status === 'failed') {
    const resolvedError =
      normalizeAgentErrorMessage(error_message) ??
      (await lastPersistedAgentError(db, agentRow, turnId != null ? { turnId } : {})) ??
      'Unknown error';
    replyText = `⚠️ Turn failed: ${resolvedError}\n\n${sessionUrl}`;
  } else if (status === 'approval') {
    const askUserPayload = extractAskUserQuestionsPayload(messages);
    if (askUserPayload) {
      const sentInteractive = await sendAskUserQuestionsToTelegram(target, {
        sessionId: session.id,
        agentId: agentRow.id,
        userId: session.user_id,
        toolCallRowId: askUserPayload.rowId,
        questions: askUserPayload.questions,
        sessionUrl,
      });
      if (sentInteractive) return;
    }
    const createSessionPayload = extractCreateSessionApprovalPayload(messages);
    if (createSessionPayload) {
      const sentApproval = await sendCreateSessionApprovalToTelegram(target, {
        sessionId: session.id,
        userId: session.user_id,
        toolCallRowId: createSessionPayload.rowId,
        data: createSessionPayload.data,
        sessionUrl,
      });
      if (sentApproval) return;
    }
    const requestMcpPayload = extractPendingMcpToolApproval(messages, 'RequestMcpServer');
    if (requestMcpPayload) {
      const sentMcpApproval = await sendRequestMcpServerApprovalToTelegram(target, {
        sessionId: session.id,
        userId: session.user_id,
        toolCallRowId: requestMcpPayload.rowId,
        data: requestMcpPayload.data,
        sessionUrl,
      });
      if (sentMcpApproval) return;
    }
    const gitPushPayload = extractPendingMcpToolApproval(messages, 'GitPush');
    if (gitPushPayload) {
      const sentPushApproval = await sendGitPushApprovalToTelegram(target, {
        sessionId: session.id,
        userId: session.user_id,
        toolCallRowId: gitPushPayload.rowId,
        data: gitPushPayload.data,
        sessionUrl,
      });
      if (sentPushApproval) return;
    }
    const sessionActionPayload = extractPendingSessionActionApproval(messages);
    if (sessionActionPayload) {
      const sentActionApproval = await sendSessionActionApprovalToTelegram(target, {
        sessionId: session.id,
        userId: session.user_id,
        toolCallRowId: sessionActionPayload.rowId,
        data: sessionActionPayload.data,
        tool: sessionActionPayload.tool,
        sessionUrl,
      });
      if (sentActionApproval) return;
    }
    const body = !mcpSend && !lastAlreadySent ? lastAssistant?.text : null;
    if (body) {
      replyText = `${markdownToPlainText(body)}\n\n${sessionUrl}`;
    } else {
      replyText = `⏸️ Session is waiting for your input in Baguette:\n${sessionUrl}`;
    }
  } else if (status === 'completed') {
    if (mcpSend || lastAlreadySent) return;
    replyText = lastAssistant?.text ? markdownToPlainText(lastAssistant.text) : null;
  }

  if (!replyText) return;

  if (status === 'completed' && lastAssistant?.row?.id != null) {
    recordSentMessageId(session.id, lastAssistant.row.id);
  }

  await sendMessage(target.token, {
    chatId: target.chatId,
    text: replyText,
    messageThreadId: target.messageThreadId,
    baseUrl: target.baseUrl,
  });
}

/**
 * Syncs a Telegram forum/private-chat topic title when a session's `label` changes.
 */
export async function syncTelegramTopicTitle(app, session) {
  if (!session?.integration_id || session.archived_at) return false;
  const label = typeof session.label === 'string' ? session.label.trim() : '';
  if (!label) return false;

  const target = await resolveTelegramTarget(app, session);
  if (!target || target.messageThreadId == null || target.messageThreadId === '') {
    return false;
  }

  try {
    return await editForumTopic(target.token, {
      chatId: target.chatId,
      messageThreadId: target.messageThreadId,
      name: label.slice(0, 128),
      baseUrl: target.baseUrl,
    });
  } catch (err) {
    logger.warn(
      { sessionId: session.id, chatId: target.chatId, err: err?.message },
      'Failed to rename Telegram forum topic on session label update'
    );
    return false;
  }
}

/**
 * Closes or reopens a Telegram forum/private-chat topic when a linked session
 * is archived or unarchived.
 */
export async function syncTelegramTopicClosedState(app, session, { closed } = {}) {
  if (!session?.integration_id) return false;
  const target = await resolveTelegramTarget(app, session, { allowArchived: Boolean(closed) });
  if (!target || target.messageThreadId == null || target.messageThreadId === '') {
    return false;
  }

  try {
    if (closed) {
      return await closeForumTopic(target.token, {
        chatId: target.chatId,
        messageThreadId: target.messageThreadId,
        baseUrl: target.baseUrl,
      });
    }
    return await reopenForumTopic(target.token, {
      chatId: target.chatId,
      messageThreadId: target.messageThreadId,
      baseUrl: target.baseUrl,
    });
  } catch (err) {
    logger.warn(
      { sessionId: session.id, chatId: target.chatId, closed: Boolean(closed), err: err?.message },
      'Failed to sync Telegram forum topic state on archive/unarchive'
    );
    return false;
  }
}
