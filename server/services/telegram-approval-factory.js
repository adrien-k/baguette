/**
 * Shared Telegram inline-keyboard approval handler.
 *
 * Callback parsing, expired/unauthorized guards, message edits, and
 * `resolveOnce` concurrency live here. Each feature module supplies formatting
 * and the domain resolution call. The session owner check (`entry.userId`)
 * is intentional — do not drop it.
 */
import logger from '../logger.js';
import { createPendingPromptStore } from './messaging/pending-prompt-store.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

export async function updateResolvedApprovalMessage(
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

function buildKeyboard(prefix, promptId, buttons) {
  return {
    inline_keyboard: [
      buttons.map((button) => ({
        text: button.text,
        callback_data: `${prefix}:${promptId}:${button.decision}`,
      })),
    ],
  };
}

/**
 * @param {object} options
 * @param {string} options.callbackPrefix
 * @param {string} options.idPrefix
 * @param {string[]} options.decisions
 * @param {{ decision: string, text: string }[]} options.buttons
 * @param {string} options.logLabel
 * @param {(data: object, sessionUrl?: string, payload?: object) => string} options.formatText
 * @param {(payload: object) => boolean} [options.validatePayload]
 * @param {(payload: object) => object} [options.entryExtras]
 * @param {(ctx: object) => Promise<{ answerText: string, showAlert?: boolean, statusLine?: string, result: object }>} options.resolve
 * @param {(entry: object, err: Error) => object} options.failureResult
 * @param {string} [options.defaultError]
 */
export function createTelegramApprovalHandler(options) {
  const store = createPendingPromptStore({ idPrefix: options.idPrefix });
  const callbackRe = new RegExp(
    `^${options.callbackPrefix}:([^:]+):(${options.decisions.join('|')})$`
  );

  function parseCallbackData(data) {
    if (typeof data !== 'string') return null;
    const match = callbackRe.exec(data.trim());
    if (!match) return null;
    return { promptId: match[1], decision: match[2] };
  }

  function resetForTests() {
    store.reset();
  }

  async function send(target, payload = {}) {
    const data = payload.data;
    if (!data?.request_id) return false;
    if (options.validatePayload && !options.validatePayload(payload)) return false;

    const promptId = store.allocateId(payload.toolCallRowId);
    const text = options.formatText(data, payload.sessionUrl, payload);
    store.set(promptId, {
      promptId,
      sessionId: payload.sessionId,
      userId: payload.userId,
      requestId: data.request_id,
      baseText: text,
      resolved: false,
      resolving: false,
      createdAt: Date.now(),
      ...(options.entryExtras ? options.entryExtras(payload) : {}),
    });

    await sendMessage(target.token, {
      chatId: target.chatId,
      text,
      messageThreadId: target.messageThreadId,
      replyMarkup: buildKeyboard(options.callbackPrefix, promptId, options.buttons),
      baseUrl: target.baseUrl,
    });
    return true;
  }

  async function handle(app, integration, callbackQuery, owner, baseUrl) {
    const parsed = parseCallbackData(callbackQuery?.data);
    if (!parsed) return null;

    const { promptId, decision } = parsed;
    const entry = store.get(promptId);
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
          `Failed to answer Telegram ${options.logLabel} callback query`
        );
      });

    if (!entry || entry.resolved) {
      await answerCb('This approval request has already been resolved or expired.');
      return { action: 'ignored', reason: 'expired_callback' };
    }

    if (entry.resolving) {
      await answerCb('This approval request is already being processed.');
      return { action: 'ignored', reason: 'in_progress' };
    }

    if (entry.userId != null && owner?.id !== entry.userId) {
      await answerCb('You are not authorized to resolve this approval.', true);
      return { action: 'ignored', reason: 'unauthorized_user' };
    }

    const session = await app.get('db')('sessions').where({ id: entry.sessionId }).first();
    if (!session) {
      entry.resolved = true;
      await answerCb('Session no longer exists.', true);
      return { action: 'ignored', reason: 'missing_session' };
    }

    let locked;
    try {
      locked = await store.resolveOnce(promptId, (lockedEntry) =>
        options.resolve({ app, session, entry: lockedEntry, decision, owner, baseUrl })
      );
    } catch (err) {
      const errMsg = err?.message || options.defaultError || 'Request failed';
      await answerCb(errMsg, true);
      if (err?.skipMessageUpdate !== true && chatId != null && messageId != null) {
        const statusLine = err?.statusLine || `⚠️ Failed: ${errMsg}`;
        await updateResolvedApprovalMessage(integration.token, {
          chatId,
          messageId,
          baseText: entry.baseText,
          statusLine,
          baseUrl,
        });
      }
      if (err?.failureResult) return err.failureResult;
      return options.failureResult(entry, err);
    }

    if (!locked.ok) {
      if (locked.reason === 'in_progress') {
        await answerCb('This approval request is already being processed.');
        return { action: 'ignored', reason: 'in_progress' };
      }
      await answerCb('This approval request has already been resolved or expired.');
      return { action: 'ignored', reason: 'expired_callback' };
    }

    const resolved = locked.result;
    await answerCb(resolved.answerText, resolved.showAlert);
    if (resolved.statusLine && chatId != null && messageId != null) {
      await updateResolvedApprovalMessage(integration.token, {
        chatId,
        messageId,
        baseText: entry.baseText,
        statusLine: resolved.statusLine,
        baseUrl,
      });
    }
    return resolved.result;
  }

  return { parseCallbackData, resetForTests, send, handle, store };
}
