import http from 'node:http';

export const E2E_TELEGRAM_BOT_TOKEN = '123456:e2e-mock-telegram-token';

function sendJson(res, statusCode, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

function parseRoute(pathname) {
  const match = /^\/bot([^/]+)\/([A-Za-z0-9_]+)$/.exec(pathname || '');
  if (!match) return null;
  return { token: decodeURIComponent(match[1]), method: match[2] };
}

/**
 * Local Telegram Bot API mock server on 127.0.0.1:0 for Playwright e2e tests.
 */
export async function startE2eMockTelegramServer({
  botUsername = 'baguette_test_bot',
  firstName = 'Baguette Test Bot',
  token = E2E_TELEGRAM_BOT_TOKEN,
} = {}) {
  let closed = false;
  let nextUpdateId = 1;
  let nextInboundMessageId = 1;
  let nextSentMessageId = 1000;
  let nextThreadId = 5000;

  /** @type {Array<object>} */
  let pendingUpdates = [];
  /** @type {Array<object>} */
  const sentMessages = [];
  /** @type {Array<object>} */
  const chatActions = [];
  /** @type {Array<object>} */
  const createdTopics = [];
  /** @type {Array<object>} */
  const editedTopics = [];
  /** @type {Array<object>} */
  const closedTopics = [];
  /** @type {Array<object>} */
  const reopenedTopics = [];
  /** @type {Array<object>} */
  const answeredCallbacks = [];
  /** @type {Array<object>} */
  const editedMessageMarkups = [];
  /** @type {Array<object>} */
  const editedMessageTexts = [];
  /** @type {Set<() => void>} */
  const pollWaiters = new Set();
  /** @type {Set<{ predicate: (msg: object) => boolean, resolve: (msg: object) => void, reject: (err: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
  const sentWaiters = new Set();

  function wakePollWaiters() {
    const waiters = [...pollWaiters];
    pollWaiters.clear();
    for (const wake of waiters) {
      wake();
    }
  }

  function flushSentWaiters(record) {
    for (const waiter of [...sentWaiters]) {
      let matched = false;
      try {
        matched = Boolean(waiter.predicate(record));
      } catch {
        matched = false;
      }
      if (matched) {
        clearTimeout(waiter.timer);
        sentWaiters.delete(waiter);
        waiter.resolve(record);
      }
    }
  }

  function collectUpdates(offset, limit) {
    if (offset !== undefined && offset !== null) {
      const numericOffset = Number(offset);
      if (Number.isFinite(numericOffset)) {
        pendingUpdates = pendingUpdates.filter((u) => u.update_id >= numericOffset);
      }
    }
    const maxItems = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 100;
    return pendingUpdates.slice(0, maxItems);
  }

  function waitForUpdates(req, timeoutSec) {
    const clampedMs = Math.min(Math.max(Number(timeoutSec) || 0, 0), 5) * 1000;
    if (clampedMs <= 0 || closed) return Promise.resolve();

    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pollWaiters.delete(finish);
        req.off('close', finish);
        resolve();
      };
      const timer = setTimeout(finish, clampedMs);
      timer.unref?.();
      pollWaiters.add(finish);
      req.once('close', finish);
    });
  }

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const route = parseRoute(parsedUrl.pathname);
    if (!route) {
      sendJson(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
      return;
    }

    if (route.token !== token) {
      sendJson(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' });
      return;
    }

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }

    if (route.method === 'getMe') {
      sendJson(res, 200, {
        ok: true,
        result: {
          id: 999001,
          is_bot: true,
          first_name: firstName,
          username: botUsername,
        },
      });
      return;
    }

    if (route.method === 'deleteWebhook') {
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'createForumTopic') {
      const threadId = nextThreadId++;
      const record = {
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        name: typeof body.name === 'string' ? body.name : 'New session',
        message_thread_id: threadId,
        icon_color: body.icon_color ?? 7322096,
      };
      createdTopics.push(record);
      sendJson(res, 200, {
        ok: true,
        result: {
          message_thread_id: threadId,
          name: record.name,
          icon_color: record.icon_color,
        },
      });
      return;
    }

    if (route.method === 'editForumTopic') {
      editedTopics.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        message_thread_id: body.message_thread_id ?? null,
        name: typeof body.name === 'string' ? body.name : null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'closeForumTopic') {
      closedTopics.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        message_thread_id: body.message_thread_id ?? null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'reopenForumTopic') {
      reopenedTopics.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        message_thread_id: body.message_thread_id ?? null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'sendChatAction') {
      chatActions.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        action: body.action ?? null,
        message_thread_id: body.message_thread_id ?? null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'sendMessage') {
      const messageId = nextSentMessageId;
      nextSentMessageId += 1;
      const rawChatId = body.chat_id;
      const numericChatId = Number(rawChatId);
      const responseChatId = Number.isFinite(numericChatId) ? numericChatId : rawChatId;
      const record = {
        message_id: messageId,
        chat_id: rawChatId != null ? String(rawChatId) : '',
        text: typeof body.text === 'string' ? body.text : String(body.text ?? ''),
        message_thread_id: body.message_thread_id ?? null,
        parse_mode: body.parse_mode ?? null,
        disable_notification: Boolean(body.disable_notification),
        reply_markup: body.reply_markup ?? null,
      };
      sentMessages.push(record);
      flushSentWaiters(record);
      sendJson(res, 200, {
        ok: true,
        result: {
          message_id: messageId,
          chat: { id: responseChatId, type: 'private' },
          text: record.text,
        },
      });
      return;
    }

    if (route.method === 'answerCallbackQuery') {
      answeredCallbacks.push({
        callback_query_id: body.callback_query_id ?? null,
        text: body.text ?? null,
        show_alert: Boolean(body.show_alert),
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'editMessageReplyMarkup') {
      editedMessageMarkups.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        message_id: body.message_id ?? null,
        reply_markup: body.reply_markup ?? null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'editMessageText') {
      editedMessageTexts.push({
        chat_id: body.chat_id != null ? String(body.chat_id) : '',
        message_id: body.message_id ?? null,
        text: typeof body.text === 'string' ? body.text : '',
        reply_markup: body.reply_markup ?? null,
      });
      sendJson(res, 200, { ok: true, result: true });
      return;
    }

    if (route.method === 'getUpdates') {
      const { offset, timeout = 0, limit = 100 } = body;
      let updates = collectUpdates(offset, limit);
      if (updates.length === 0 && !closed) {
        await waitForUpdates(req, timeout);
        if (closed || req.destroyed || res.writableEnded) {
          sendJson(res, 200, { ok: true, result: [] });
          return;
        }
        updates = collectUpdates(offset, limit);
      }
      sendJson(res, 200, { ok: true, result: updates });
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error_code: 404,
      description: `Unknown method: ${route.method}`,
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();

  function pushUpdate({
    chatId,
    text,
    from = { id: 4242, is_bot: false, first_name: 'Adrien', username: 'adrien' },
    messageThreadId,
  }) {
    const updateId = nextUpdateId;
    nextUpdateId += 1;
    const messageId = nextInboundMessageId;
    nextInboundMessageId += 1;
    const numericChatId = Number(chatId);
    const resolvedChatId = Number.isFinite(numericChatId) ? numericChatId : chatId;
    const message = {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      from,
      chat: { id: resolvedChatId, type: 'private' },
      text,
    };
    if (messageThreadId !== undefined && messageThreadId !== null) {
      message.message_thread_id = messageThreadId;
    }
    const update = { update_id: updateId, message };
    pendingUpdates.push(update);
    wakePollWaiters();
    return update;
  }

  function pushCallbackQuery({
    chatId,
    messageId,
    messageThreadId = null,
    data,
    from = { id: 4242, is_bot: false, first_name: 'Adrien', username: 'adrien' },
    callbackQueryId = `cb-${nextUpdateId}`,
  }) {
    const updateId = nextUpdateId;
    nextUpdateId += 1;
    const numericChatId = Number(chatId);
    const resolvedChatId = Number.isFinite(numericChatId) ? numericChatId : chatId;
    const update = {
      update_id: updateId,
      callback_query: {
        id: String(callbackQueryId),
        from,
        data: String(data),
        message: {
          message_id: Number(messageId),
          chat: { id: resolvedChatId, type: 'private' },
          ...(messageThreadId != null ? { message_thread_id: Number(messageThreadId) } : {}),
        },
      },
    };
    pendingUpdates.push(update);
    wakePollWaiters();
    return update;
  }

  function waitForSentMessage(predicate, timeoutMs = 30_000) {
    const existing = sentMessages.find((msg) => {
      try {
        return Boolean(predicate(msg));
      } catch {
        return false;
      }
    });
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          sentWaiters.delete(waiter);
          const recent = sentMessages.slice(-5).map((m) => m.text);
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for Telegram message (total sent: ${sentMessages.length}, recent: ${JSON.stringify(recent)})`
            )
          );
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      sentWaiters.add(waiter);
    });
  }

  function getSentMessages() {
    return [...sentMessages];
  }

  function getChatActions() {
    return [...chatActions];
  }

  function getCreatedTopics() {
    return [...createdTopics];
  }

  function getEditedTopics() {
    return [...editedTopics];
  }

  function getClosedTopics() {
    return [...closedTopics];
  }

  function getReopenedTopics() {
    return [...reopenedTopics];
  }

  function getAnsweredCallbacks() {
    return [...answeredCallbacks];
  }

  function getEditedMessageMarkups() {
    return [...editedMessageMarkups];
  }

  function getEditedMessageTexts() {
    return [...editedMessageTexts];
  }

  function reset() {
    pendingUpdates = [];
    sentMessages.length = 0;
    chatActions.length = 0;
    createdTopics.length = 0;
    editedTopics.length = 0;
    closedTopics.length = 0;
    reopenedTopics.length = 0;
    answeredCallbacks.length = 0;
    editedMessageMarkups.length = 0;
    editedMessageTexts.length = 0;
  }

  async function close() {
    closed = true;
    wakePollWaiters();
    for (const waiter of [...sentWaiters]) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Mock Telegram server closed'));
    }
    sentWaiters.clear();
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    pushUpdate,
    pushCallbackQuery,
    waitForSentMessage,
    getSentMessages,
    getChatActions,
    getCreatedTopics,
    getEditedTopics,
    getClosedTopics,
    getReopenedTopics,
    getAnsweredCallbacks,
    getEditedMessageMarkups,
    getEditedMessageTexts,
    reset,
    close,
  };
}
