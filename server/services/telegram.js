/**
 * Thin Telegram Bot API client.
 *
 * Pure network helpers only — no DB access. Callers pass a bot token.
 */
import { getTelegramApiBaseUrl } from '../config.js';
import { escapeGithubHashRefs } from '../../shared/agent-display-title.js';

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

function getErrorHint(errorCode, description, retryAfter) {
  switch (errorCode) {
    case 401:
      return 'The Telegram bot token is invalid or was revoked. Update it in Settings → Integrations.';
    case 403:
      return 'The bot was blocked by the user or kicked from the chat, or lacks permission to post there.';
    case 400:
      if (/chat not found/i.test(description || '')) {
        return 'Chat not found. Start a conversation with the bot first or verify the chat ID.';
      }
      return null;
    case 409:
      return 'Conflict with another poller or active webhook for this bot token. Delete the webhook or stop the other polling instance.';
    case 429:
      if (retryAfter != null) {
        return `Telegram rate-limited the request. Retry after ${retryAfter}s.`;
      }
      return 'Telegram rate-limited the request. Retry in a few seconds.';
    default:
      return null;
  }
}

export class TelegramApiError extends Error {
  constructor(method, { errorCode = null, description = '', retryAfter = null } = {}) {
    const hint = getErrorHint(errorCode, description, retryAfter);
    const codePart = errorCode != null ? `${errorCode} ` : '';
    const detail = `${codePart}${description || 'Unknown Telegram API error'}`.trim();
    const message = hint
      ? `Telegram ${method} failed: ${detail} — ${hint}`
      : `Telegram ${method} failed: ${detail}`;
    super(message);
    this.name = 'TelegramApiError';
    this.telegramMethod = method;
    this.errorCode = errorCode;
    this.description = description;
    this.retryAfter = retryAfter;
  }
}

export function resolveBaseUrl(baseUrl) {
  if (typeof baseUrl === 'string') {
    const trimmed = baseUrl.trim().replace(/\/+$/, '');
    if (trimmed) return trimmed;
  }
  return getTelegramApiBaseUrl();
}

export function splitTelegramMessage(text, maxLen = TELEGRAM_MAX_MESSAGE_LENGTH) {
  const limit =
    Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : TELEGRAM_MAX_MESSAGE_LENGTH;
  const str = text == null ? '' : String(text);
  if (str.length <= limit) return [str];

  const chunks = [];
  let remaining = str;
  while (remaining.length > limit) {
    const slice = remaining.slice(0, limit);
    let splitIdx = slice.lastIndexOf('\n');
    if (splitIdx <= 0) {
      splitIdx = slice.lastIndexOf(' ');
    }
    if (splitIdx > 0) {
      chunks.push(remaining.slice(0, splitIdx));
      remaining = remaining.slice(splitIdx + 1);
    } else {
      chunks.push(slice);
      remaining = remaining.slice(limit);
    }
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

function normalizeThreadId(messageThreadId) {
  if (messageThreadId === undefined || messageThreadId === null || messageThreadId === '') {
    return undefined;
  }
  if (typeof messageThreadId === 'number') {
    return Number.isFinite(messageThreadId) ? messageThreadId : undefined;
  }
  const trimmed = String(messageThreadId).trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  return trimmed;
}

async function request(token, method, body, { baseUrl, signal } = {}) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken) {
    throw new TelegramApiError(method, {
      errorCode: 401,
      description: 'Unauthorized: missing bot token',
    });
  }

  const url = `${resolveBaseUrl(baseUrl)}/bot${trimmedToken}/${method}`;
  const init = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'baguette-app',
    },
    body: JSON.stringify(body ?? {}),
  };
  if (signal) {
    init.signal = signal;
  }

  const res = await fetch(url, init);
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Telegram ${method} returned a non-JSON response (HTTP ${res.status})`);
  }

  if (!payload || !payload.ok) {
    const errorCode = payload?.error_code ?? res.status;
    const description = payload?.description || `HTTP ${res.status}`;
    const retryAfter = payload?.parameters?.retry_after ?? null;
    throw new TelegramApiError(method, { errorCode, description, retryAfter });
  }

  return payload.result;
}

/** Verifies the bot token and returns basic bot identity fields. */
export async function getMe(token, { baseUrl, signal } = {}) {
  const result = await request(token, 'getMe', {}, { baseUrl, signal });
  return {
    bot_id: result.id,
    username: result.username ?? null,
    first_name: result.first_name ?? null,
    is_bot: Boolean(result.is_bot),
  };
}

/** Removes any configured webhook so long-polling via getUpdates can run without 409 conflicts. */
export async function deleteWebhook(token, { dropPendingUpdates = false, baseUrl, signal } = {}) {
  await request(
    token,
    'deleteWebhook',
    { drop_pending_updates: Boolean(dropPendingUpdates) },
    { baseUrl, signal }
  );
  return true;
}

/** Fetches pending updates via Telegram long-polling. */
export async function getUpdates(
  token,
  {
    offset,
    timeout = 30,
    limit = 100,
    allowedUpdates = ['message', 'callback_query'],
    baseUrl,
    signal,
  } = {}
) {
  const body = {
    timeout,
    limit,
  };
  if (offset !== undefined && offset !== null) {
    body.offset = offset;
  }
  if (Array.isArray(allowedUpdates)) {
    body.allowed_updates = allowedUpdates;
  }
  const result = await request(token, 'getUpdates', body, { baseUrl, signal });
  return Array.isArray(result) ? result : [];
}

function isEntityParseError(err) {
  return (
    err instanceof TelegramApiError &&
    err.errorCode === 400 &&
    /can't parse entities/i.test(err.description || '')
  );
}

/** Escape `#N` digit refs so Telegram does not treat them as hashtag entities. */
export function prepareTelegramOutboundText(text) {
  return escapeGithubHashRefs(text);
}

/**
 * Sends a text message to a Telegram chat, automatically splitting messages longer than
 * 4096 chars and falling back to plain text if Telegram rejects formatted entities.
 */
export async function sendMessage(
  token,
  {
    chatId,
    text,
    messageThreadId,
    replyToMessageId,
    parseMode,
    disableNotification = false,
    replyMarkup,
    baseUrl,
    signal,
  } = {}
) {
  if (chatId === undefined || chatId === null || String(chatId).trim() === '') {
    throw new Error('A Telegram chatId is required to send a message.');
  }

  const chunks = splitTelegramMessage(prepareTelegramOutboundText(text));
  const threadId = normalizeThreadId(messageThreadId);
  const messageIds = [];
  let resolvedChatId = chatId;

  for (let i = 0; i < chunks.length; i += 1) {
    const body = {
      chat_id: chatId,
      text: chunks[i],
    };
    if (threadId !== undefined) {
      body.message_thread_id = threadId;
    }
    if (
      i === 0 &&
      replyToMessageId !== undefined &&
      replyToMessageId !== null &&
      replyToMessageId !== ''
    ) {
      body.reply_to_message_id = replyToMessageId;
    }
    if (parseMode) {
      body.parse_mode = parseMode;
    }
    if (disableNotification) {
      body.disable_notification = true;
    }
    if (i === chunks.length - 1 && replyMarkup && typeof replyMarkup === 'object') {
      body.reply_markup = replyMarkup;
    }

    let sent;
    try {
      sent = await request(token, 'sendMessage', body, { baseUrl, signal });
    } catch (err) {
      if (parseMode && isEntityParseError(err)) {
        const plainBody = { ...body };
        delete plainBody.parse_mode;
        sent = await request(token, 'sendMessage', plainBody, { baseUrl, signal });
      } else {
        throw err;
      }
    }

    if (sent?.message_id !== undefined && sent?.message_id !== null) {
      messageIds.push(sent.message_id);
    }
    if (sent?.chat?.id !== undefined && sent?.chat?.id !== null) {
      resolvedChatId = sent.chat.id;
    }
  }

  return {
    message_id: messageIds[0] ?? null,
    message_ids: messageIds,
    chat_id: resolvedChatId,
  };
}

/** Sends a best-effort chat action (e.g. typing indicator). Never throws on transient failures. */
export async function sendChatAction(
  token,
  { chatId, action = 'typing', messageThreadId, baseUrl, signal } = {}
) {
  if (!token || chatId === undefined || chatId === null || String(chatId).trim() === '') {
    return false;
  }

  const body = {
    chat_id: chatId,
    action,
  };
  const threadId = normalizeThreadId(messageThreadId);
  if (threadId !== undefined) {
    body.message_thread_id = threadId;
  }

  try {
    await request(token, 'sendChatAction', body, { baseUrl, signal });
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a new forum/threaded topic in a forum supergroup or a bot private chat
 * with Threaded Mode enabled in `@BotFather`.
 *
 * @returns {Promise<{ message_thread_id: number, name: string, icon_color: number | null }>}
 */
export async function createForumTopic(
  token,
  { chatId, name, iconColor, iconCustomEmojiId, baseUrl, signal } = {}
) {
  if (!token) throw new Error('Telegram bot token is required');
  if (chatId === undefined || chatId === null || String(chatId).trim() === '') {
    throw new Error('Telegram chat_id is required');
  }
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 128) : '';
  if (!cleanName) {
    throw new Error('Topic name is required');
  }

  const body = {
    chat_id: chatId,
    name: cleanName,
  };
  if (iconColor !== undefined && iconColor !== null) {
    body.icon_color = iconColor;
  }
  if (iconCustomEmojiId) {
    body.icon_custom_emoji_id = iconCustomEmojiId;
  }

  const result = await request(token, 'createForumTopic', body, { baseUrl, signal });
  return {
    message_thread_id: result?.message_thread_id,
    name: result?.name ?? cleanName,
    icon_color: result?.icon_color ?? null,
  };
}

function assertForumTopicTarget(token, chatId, messageThreadId) {
  if (!token) throw new Error('Telegram bot token is required');
  if (chatId === undefined || chatId === null || String(chatId).trim() === '') {
    throw new Error('Telegram chat_id is required');
  }
  const threadId = normalizeThreadId(messageThreadId);
  if (threadId === undefined) {
    throw new Error('Telegram message_thread_id is required');
  }
  return threadId;
}

/**
 * Edits the name and/or icon of an existing forum/threaded topic in Telegram.
 *
 * @returns {Promise<boolean>}
 */
export async function editForumTopic(
  token,
  { chatId, messageThreadId, name, iconCustomEmojiId, baseUrl, signal } = {}
) {
  const threadId = assertForumTopicTarget(token, chatId, messageThreadId);

  const body = {
    chat_id: chatId,
    message_thread_id: threadId,
  };
  if (typeof name === 'string' && name.trim()) {
    body.name = name.trim().slice(0, 128);
  }
  if (iconCustomEmojiId !== undefined && iconCustomEmojiId !== null) {
    body.icon_custom_emoji_id = iconCustomEmojiId;
  }
  if (body.name === undefined && body.icon_custom_emoji_id === undefined) {
    return false;
  }

  await request(token, 'editForumTopic', body, { baseUrl, signal });
  return true;
}

/**
 * Closes an open forum/threaded topic in Telegram.
 *
 * @returns {Promise<boolean>}
 */
export async function closeForumTopic(token, { chatId, messageThreadId, baseUrl, signal } = {}) {
  const threadId = assertForumTopicTarget(token, chatId, messageThreadId);
  await request(
    token,
    'closeForumTopic',
    { chat_id: chatId, message_thread_id: threadId },
    { baseUrl, signal }
  );
  return true;
}

/**
 * Reopens a closed forum/threaded topic in Telegram.
 *
 * @returns {Promise<boolean>}
 */
export async function reopenForumTopic(token, { chatId, messageThreadId, baseUrl, signal } = {}) {
  const threadId = assertForumTopicTarget(token, chatId, messageThreadId);
  await request(
    token,
    'reopenForumTopic',
    { chat_id: chatId, message_thread_id: threadId },
    { baseUrl, signal }
  );
  return true;
}

function assertMessageTarget(token, chatId, messageId) {
  if (!token) throw new Error('Telegram bot token is required');
  if (chatId === undefined || chatId === null || String(chatId).trim() === '') {
    throw new Error('Telegram chat_id is required');
  }
  if (messageId === undefined || messageId === null || String(messageId).trim() === '') {
    throw new Error('Telegram message_id is required');
  }
}

/**
 * Answers a Telegram inline keyboard `callback_query` to dismiss the button spinner.
 *
 * @returns {Promise<boolean>}
 */
export async function answerCallbackQuery(
  token,
  { callbackQueryId, text, showAlert = false, baseUrl, signal } = {}
) {
  if (!token) throw new Error('Telegram bot token is required');
  if (!callbackQueryId) throw new Error('Telegram callback_query_id is required');
  const body = { callback_query_id: String(callbackQueryId) };
  if (typeof text === 'string' && text) {
    body.text = text.slice(0, 200);
  }
  if (showAlert) {
    body.show_alert = true;
  }
  await request(token, 'answerCallbackQuery', body, { baseUrl, signal });
  return true;
}

/**
 * Updates the inline keyboard markup of an existing Telegram message.
 *
 * @returns {Promise<boolean>}
 */
export async function editMessageReplyMarkup(
  token,
  { chatId, messageId, replyMarkup, baseUrl, signal } = {}
) {
  assertMessageTarget(token, chatId, messageId);
  const body = {
    chat_id: chatId,
    message_id: Number(messageId),
    reply_markup: replyMarkup ?? { inline_keyboard: [] },
  };
  await request(token, 'editMessageReplyMarkup', body, { baseUrl, signal });
  return true;
}

/**
 * Edits the text and optional inline keyboard of an existing Telegram message.
 *
 * @returns {Promise<boolean>}
 */
export async function editMessageText(
  token,
  { chatId, messageId, text, parseMode, replyMarkup, baseUrl, signal } = {}
) {
  assertMessageTarget(token, chatId, messageId);
  const body = {
    chat_id: chatId,
    message_id: Number(messageId),
    text: prepareTelegramOutboundText(String(text ?? '')).slice(0, 4096),
  };
  if (parseMode) body.parse_mode = parseMode;
  if (replyMarkup !== undefined) body.reply_markup = replyMarkup;
  await request(token, 'editMessageText', body, { baseUrl, signal });
  return true;
}
