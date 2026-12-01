/**
 * Unit tests for the Telegram Bot API client, config helpers, and 109_integrations migration.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  TelegramApiError,
  resolveBaseUrl,
  splitTelegramMessage,
  getMe,
  deleteWebhook,
  getUpdates,
  sendMessage,
  sendChatAction,
  createForumTopic,
  editForumTopic,
  closeForumTopic,
  reopenForumTopic,
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  prepareTelegramOutboundText,
} from '../telegram.js';
import { GITHUB_REF_WORD_JOINER } from '../../../shared/agent-display-title.js';
import { getTelegramApiBaseUrl, getTelegramPollTimeoutSec } from '../../config.js';
import { createMigratedTestDb } from '../../test-utils/db.js';
import { up as migrationUp, down as migrationDown } from '../../migrations/109_integrations.js';
import {
  up as migration110Up,
  down as migration110Down,
} from '../../migrations/110_global_telegram_integrations.js';

const TOKEN = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';

function mockTelegram(...responses) {
  const fetchMock = vi.fn();
  for (const res of responses) {
    const status =
      res.status ?? (res.payload?.ok === false ? (res.payload.error_code ?? 400) : 200);
    const payload = res.payload ?? res;
    fetchMock.mockResolvedValueOnce({
      status,
      json: async () => payload,
    });
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callUrl(fetchMock, index = 0) {
  return fetchMock.mock.calls[index][0];
}

function callBody(fetchMock, index = 0) {
  return JSON.parse(fetchMock.mock.calls[index][1].body);
}

const savedEnv = {
  TELEGRAM_API_BASE_URL: process.env.TELEGRAM_API_BASE_URL,
  TELEGRAM_POLL_TIMEOUT_SEC: process.env.TELEGRAM_POLL_TIMEOUT_SEC,
  ENABLE_MOCK_AGENT: process.env.ENABLE_MOCK_AGENT,
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
});

describe('Telegram config helpers & resolveBaseUrl', () => {
  it('defaults base URL to https://api.telegram.org and strips trailing slashes', () => {
    delete process.env.TELEGRAM_API_BASE_URL;
    expect(getTelegramApiBaseUrl()).toBe('https://api.telegram.org');
    expect(resolveBaseUrl()).toBe('https://api.telegram.org');

    process.env.TELEGRAM_API_BASE_URL = '  http://127.0.0.1:9999///  ';
    expect(getTelegramApiBaseUrl()).toBe('http://127.0.0.1:9999');
    expect(resolveBaseUrl()).toBe('http://127.0.0.1:9999');
    expect(resolveBaseUrl('http://localhost:8080/')).toBe('http://localhost:8080');
  });

  it('computes poll timeout from env or ENABLE_MOCK_AGENT fallback', () => {
    delete process.env.TELEGRAM_POLL_TIMEOUT_SEC;
    delete process.env.ENABLE_MOCK_AGENT;
    expect(getTelegramPollTimeoutSec()).toBe(30);

    process.env.ENABLE_MOCK_AGENT = 'true';
    expect(getTelegramPollTimeoutSec()).toBe(2);

    process.env.ENABLE_MOCK_AGENT = '1';
    expect(getTelegramPollTimeoutSec()).toBe(2);

    process.env.TELEGRAM_POLL_TIMEOUT_SEC = '15';
    expect(getTelegramPollTimeoutSec()).toBe(15);
  });
});

describe('TelegramApiError & request handling', () => {
  it('throws 401 TelegramApiError without calling fetch when token is missing', async () => {
    const fetchMock = mockTelegram();
    const err = await getMe('').catch((e) => e);
    expect(err).toBeInstanceOf(TelegramApiError);
    expect(err.errorCode).toBe(401);
    expect(err.telegramMethod).toBe('getMe');
    expect(err.message).toMatch(/invalid or was revoked/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('includes actionable hints for 401, 403, 400 chat not found, 409, and 429 retry_after', async () => {
    const cases = [
      {
        payload: { ok: false, error_code: 401, description: 'Unauthorized' },
        expectedCode: 401,
        pattern: /invalid or was revoked/i,
      },
      {
        payload: {
          ok: false,
          error_code: 403,
          description: 'Forbidden: bot was blocked by the user',
        },
        expectedCode: 403,
        pattern: /blocked.*kicked/i,
      },
      {
        payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' },
        expectedCode: 400,
        pattern: /Start a conversation with the bot/i,
      },
      {
        payload: {
          ok: false,
          error_code: 409,
          description: 'Conflict: terminated by other getUpdates request',
        },
        expectedCode: 409,
        pattern: /Conflict with another poller or active webhook/i,
      },
      {
        payload: {
          ok: false,
          error_code: 429,
          description: 'Too Many Requests: retry after 12',
          parameters: { retry_after: 12 },
        },
        expectedCode: 429,
        expectedRetryAfter: 12,
        pattern: /rate-limited.*12s/i,
      },
    ];

    for (const c of cases) {
      mockTelegram({ status: c.expectedCode, payload: c.payload });
      const err = await getUpdates(TOKEN).catch((e) => e);
      expect(err).toBeInstanceOf(TelegramApiError);
      expect(err.errorCode).toBe(c.expectedCode);
      expect(err.description).toBe(c.payload.description);
      expect(err.telegramMethod).toBe('getUpdates');
      if (c.expectedRetryAfter !== undefined) {
        expect(err.retryAfter).toBe(c.expectedRetryAfter);
      }
      expect(err.message).toMatch(c.pattern);
    }
  });

  it('surfaces non-JSON responses clearly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        status: 502,
        json: async () => {
          throw new Error('invalid json');
        },
      })
    );
    await expect(getMe(TOKEN)).rejects.toThrow(/non-JSON response \(HTTP 502\)/);
  });
});

describe('API methods', () => {
  it('getMe returns normalized snake_case bot identity', async () => {
    const fetchMock = mockTelegram({
      ok: true,
      result: { id: 987654, is_bot: true, first_name: 'Baguette Bot', username: 'baguette_bot' },
    });

    const me = await getMe(TOKEN, { baseUrl: 'http://mock-tg.local/' });
    expect(me).toEqual({
      bot_id: 987654,
      username: 'baguette_bot',
      first_name: 'Baguette Bot',
      is_bot: true,
    });
    expect(callUrl(fetchMock)).toBe(`http://mock-tg.local/bot${TOKEN}/getMe`);
  });

  it('deleteWebhook posts drop_pending_updates and returns true', async () => {
    const fetchMock = mockTelegram({ ok: true, result: true });
    const ok = await deleteWebhook(TOKEN, { dropPendingUpdates: true });
    expect(ok).toBe(true);
    expect(callUrl(fetchMock)).toBe(`https://api.telegram.org/bot${TOKEN}/deleteWebhook`);
    expect(callBody(fetchMock)).toEqual({ drop_pending_updates: true });
  });

  it('getUpdates passes offset, timeout, limit, allowed_updates, and abort signal', async () => {
    const updates = [{ update_id: 42, message: { message_id: 1, text: 'hello' } }];
    const fetchMock = mockTelegram({ ok: true, result: updates });
    const controller = new AbortController();

    const result = await getUpdates(TOKEN, {
      offset: 42,
      timeout: 10,
      limit: 50,
      allowedUpdates: ['message', 'edited_message'],
      signal: controller.signal,
    });

    expect(result).toEqual(updates);
    expect(callBody(fetchMock)).toEqual({
      offset: 42,
      timeout: 10,
      limit: 50,
      allowed_updates: ['message', 'edited_message'],
    });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('sendChatAction sends typing action and suppresses errors best-effort', async () => {
    const fetchMock = mockTelegram({ ok: true, result: true });
    const ok = await sendChatAction(TOKEN, {
      chatId: 12345,
      messageThreadId: '77',
    });
    expect(ok).toBe(true);
    expect(callBody(fetchMock)).toEqual({
      chat_id: 12345,
      action: 'typing',
      message_thread_id: 77,
    });

    mockTelegram({ status: 500, payload: { ok: false, error_code: 500, description: 'oops' } });
    const failed = await sendChatAction(TOKEN, { chatId: 12345 });
    expect(failed).toBe(false);
  });
});

describe('splitTelegramMessage & sendMessage', () => {
  it('splits at newline and space boundaries and hard-splits long unbroken words', () => {
    expect(splitTelegramMessage('short', 10)).toEqual(['short']);

    const byNewline = `${'a'.repeat(6)}\n${'b'.repeat(6)}`;
    expect(splitTelegramMessage(byNewline, 10)).toEqual(['aaaaaa', 'bbbbbb']);

    const bySpace = `${'a'.repeat(6)} ${'b'.repeat(6)}`;
    expect(splitTelegramMessage(bySpace, 10)).toEqual(['aaaaaa', 'bbbbbb']);

    const unbroken = 'x'.repeat(25);
    expect(splitTelegramMessage(unbroken, 10)).toEqual(['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx']);
  });

  it('chunks messages > 4096 chars and only attaches reply_to_message_id on the first chunk', async () => {
    const part1 = 'a'.repeat(3000);
    const part2 = 'b'.repeat(2000);
    const longText = `${part1}\n${part2}`;

    const fetchMock = mockTelegram(
      { ok: true, result: { message_id: 101, chat: { id: 555 } } },
      { ok: true, result: { message_id: 102, chat: { id: 555 } } }
    );

    const res = await sendMessage(TOKEN, {
      chatId: 555,
      text: longText,
      messageThreadId: 9,
      replyToMessageId: 88,
      disableNotification: true,
    });

    expect(res).toEqual({ message_id: 101, message_ids: [101, 102], chat_id: 555 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const first = callBody(fetchMock, 0);
    const second = callBody(fetchMock, 1);
    expect(first.text).toBe(part1);
    expect(first.text.length).toBeLessThanOrEqual(4096);
    expect(first.reply_to_message_id).toBe(88);
    expect(first.message_thread_id).toBe(9);
    expect(first.disable_notification).toBe(true);

    expect(second.text).toBe(part2);
    expect(second.text.length).toBeLessThanOrEqual(4096);
    expect(second.reply_to_message_id).toBeUndefined();
    expect(second.message_thread_id).toBe(9);
  });

  it('retries without parse_mode when Telegram rejects entity parsing', async () => {
    const fetchMock = mockTelegram(
      {
        status: 400,
        payload: {
          ok: false,
          error_code: 400,
          description: "Bad Request: can't parse entities: Can't find end of the entity",
        },
      },
      { ok: true, result: { message_id: 201, chat: { id: 555 } } }
    );

    const res = await sendMessage(TOKEN, {
      chatId: 555,
      text: 'broken _markdown',
      parseMode: 'MarkdownV2',
    });

    expect(res).toEqual({ message_id: 201, message_ids: [201], chat_id: 555 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(callBody(fetchMock, 0).parse_mode).toBe('MarkdownV2');
    expect(callBody(fetchMock, 1).parse_mode).toBeUndefined();
    expect(callBody(fetchMock, 1).text).toBe('broken _markdown');
  });

  it('does not retry non-entity 400 errors even when parseMode is set', async () => {
    const fetchMock = mockTelegram({
      status: 400,
      payload: { ok: false, error_code: 400, description: 'Bad Request: chat not found' },
    });

    await expect(
      sendMessage(TOKEN, { chatId: 999, text: 'hi', parseMode: 'MarkdownV2' })
    ).rejects.toThrow(/chat not found/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('inserts a word joiner after # before digits on outbound text', async () => {
    const fetchMock = mockTelegram({
      ok: true,
      result: { message_id: 301, chat: { id: 555 } },
    });

    await sendMessage(TOKEN, { chatId: 555, text: 'Fixes issue #42 and session #7' });

    expect(prepareTelegramOutboundText('Fixes issue #42')).toBe(
      `Fixes issue #${GITHUB_REF_WORD_JOINER}42`
    );
    expect(callBody(fetchMock, 0).text).toBe(
      `Fixes issue #${GITHUB_REF_WORD_JOINER}42 and session #${GITHUB_REF_WORD_JOINER}7`
    );
  });
});

describe('109_integrations migration smoke test', () => {
  let db;

  afterEach(async () => {
    await db?.destroy();
    db = null;
  });

  it('creates tables, columns, indexes, constraints, and rolls back cleanly without rebuilding sessions', async () => {
    db = await createMigratedTestDb();
    await db.raw('PRAGMA foreign_keys = ON');

    expect(await db.schema.hasTable('integrations')).toBe(true);
    expect(await db.schema.hasTable('integration_threads')).toBe(true);
    expect(await db.schema.hasTable('user_telegram_settings')).toBe(true);
    expect(await db.schema.hasColumn('integrations', 'user_id')).toBe(false);
    expect(await db.schema.hasColumn('sessions', 'integration_id')).toBe(true);
    expect(await db.schema.hasColumn('sessions', 'integration_context_json')).toBe(true);

    const sessionIndexes = await db.raw("PRAGMA index_list('sessions')");
    const indexNames = sessionIndexes.map((idx) => idx.name);
    expect(indexNames).toContain('sessions_integration_id_idx');
    expect(indexNames).toContain('sessions_user_integration_idx');

    const [userId] = await db('users').insert({
      github_id: 1001,
      username: 'tg-tester',
      status: 'approved',
    });
    const [integrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'My Bot',
      token_encrypted: 'enc-token',
    });
    const integration = await db('integrations').where({ id: integrationId }).first();
    expect(integration.enabled).toBe(1);
    expect(integration.config_json).toBe('{}');
    expect(integration.last_update_id).toBeNull();

    // Unique (type, name) enforced on global integrations
    await expect(
      db('integrations').insert({
        type: 'telegram',
        name: 'My Bot',
        token_encrypted: 'enc-token-2',
      })
    ).rejects.toThrow();

    const [sessionId] = await db('sessions').insert({
      user_id: userId,
      repo_full_name: 'o/r',
      base_branch: 'main',
      short_id: 'tg01',
      initial_prompt: 'hello from telegram',
      status: 'stopped',
      integration_id: integrationId,
      integration_context_json: JSON.stringify({ chat_id: '42' }),
    });

    await db('integration_threads').insert({
      integration_id: integrationId,
      external_chat_id: '42',
      session_id: sessionId,
    });
    const thread = await db('integration_threads').where({ integration_id: integrationId }).first();
    expect(thread.external_thread_id).toBe('');

    // Unique (integration_id, external_chat_id, external_thread_id) enforced
    await expect(
      db('integration_threads').insert({
        integration_id: integrationId,
        external_chat_id: '42',
        external_thread_id: '',
        session_id: sessionId,
      })
    ).rejects.toThrow();

    // Cascade delete from integrations -> integration_threads
    await db('integrations').where({ id: integrationId }).del();
    const remainingThreads = await db('integration_threads').where({
      integration_id: integrationId,
    });
    expect(remainingThreads).toHaveLength(0);

    // Down migrations must work cleanly with foreign keys enabled and existing sessions rows
    await migration110Down(db);
    expect(await db.schema.hasTable('user_telegram_settings')).toBe(false);
    await migrationDown(db);
    expect(await db.schema.hasTable('integrations')).toBe(false);
    expect(await db.schema.hasTable('integration_threads')).toBe(false);
    expect(await db.schema.hasColumn('sessions', 'integration_id')).toBe(false);
    expect(await db.schema.hasColumn('sessions', 'integration_context_json')).toBe(false);

    // Existing session row survives down migration intact
    const sessionAfterDown = await db('sessions').where({ id: sessionId }).first();
    expect(sessionAfterDown.short_id).toBe('tg01');

    // Re-running 109 + 110 migrates legacy per-user integrations into global + user_telegram_settings
    await migrationUp(db);
    const [legacyIntId] = await db('integrations').insert({
      user_id: userId,
      type: 'telegram',
      name: 'Legacy Bot',
      token_encrypted: 'enc-legacy',
      config_json: JSON.stringify({
        bot_username: 'legacy_bot',
        default_chat_id: '555123',
        allowed_repo_ids: [10],
      }),
    });
    await migration110Up(db);
    expect(await db.schema.hasColumn('integrations', 'user_id')).toBe(false);
    const migratedBot = await db('integrations').where({ id: legacyIntId }).first();
    expect(migratedBot.name).toBe('Legacy Bot');
    expect(JSON.parse(migratedBot.config_json)).toEqual({
      bot_username: 'legacy_bot',
      api_base_url: null,
    });
    const migratedUserSettings = await db('user_telegram_settings')
      .where({ user_id: userId })
      .first();
    expect(migratedUserSettings.default_chat_id).toBe('555123');
    expect(JSON.parse(migratedUserSettings.allowed_repo_ids_json)).toEqual([10]);
  });

  it('createForumTopic posts chat_id and truncated name to Telegram API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        result: { message_thread_id: 9001, name: 'Fix bug', icon_color: 7322096 },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await createForumTopic('tok-1', {
      chatId: '42',
      name: 'Fix bug',
      baseUrl: 'http://127.0.0.1:9999',
    });
    expect(res).toEqual({ message_thread_id: 9001, name: 'Fix bug', icon_color: 7322096 });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9999/bottok-1/createForumTopic',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ chat_id: '42', name: 'Fix bug' }),
      })
    );
    vi.unstubAllGlobals();
  });

  it('editForumTopic posts chat_id, message_thread_id, and truncated name to Telegram API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const longName = 'A'.repeat(150);
    const ok = await editForumTopic('tok-1', {
      chatId: '42',
      messageThreadId: 9001,
      name: longName,
      baseUrl: 'http://127.0.0.1:9999',
    });
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9999/bottok-1/editForumTopic',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          chat_id: '42',
          message_thread_id: 9001,
          name: 'A'.repeat(128),
        }),
      })
    );
    vi.unstubAllGlobals();
  });

  it('closeForumTopic and reopenForumTopic post chat_id and message_thread_id to Telegram API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      closeForumTopic('tok-1', {
        chatId: '42',
        messageThreadId: 9001,
        baseUrl: 'http://127.0.0.1:9999',
      })
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:9999/bottok-1/closeForumTopic',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ chat_id: '42', message_thread_id: 9001 }),
      })
    );

    await expect(
      reopenForumTopic('tok-1', {
        chatId: '42',
        messageThreadId: 9001,
        baseUrl: 'http://127.0.0.1:9999',
      })
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:9999/bottok-1/reopenForumTopic',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ chat_id: '42', message_thread_id: 9001 }),
      })
    );
    vi.unstubAllGlobals();
  });

  it('sendMessage attaches reply_markup and answerCallbackQuery / editMessage* call Telegram API', async () => {
    const fetchMock = mockTelegram(
      { ok: true, result: { message_id: 301, chat: { id: 42 } } },
      { ok: true, result: true },
      { ok: true, result: true },
      { ok: true, result: true }
    );

    const markup = {
      inline_keyboard: [[{ text: 'Yes', callback_data: 'auq:1:0:0' }]],
    };
    await sendMessage(TOKEN, {
      chatId: 42,
      text: 'Proceed?',
      replyMarkup: markup,
    });
    expect(callBody(fetchMock, 0)).toEqual({
      chat_id: 42,
      text: 'Proceed?',
      reply_markup: markup,
    });

    await expect(
      answerCallbackQuery(TOKEN, { callbackQueryId: 'cb-1', text: 'Selected: Yes' })
    ).resolves.toBe(true);
    expect(callBody(fetchMock, 1)).toEqual({
      callback_query_id: 'cb-1',
      text: 'Selected: Yes',
    });

    await expect(
      editMessageReplyMarkup(TOKEN, {
        chatId: 42,
        messageId: 301,
        replyMarkup: { inline_keyboard: [] },
      })
    ).resolves.toBe(true);
    expect(callBody(fetchMock, 2)).toEqual({
      chat_id: 42,
      message_id: 301,
      reply_markup: { inline_keyboard: [] },
    });

    await expect(
      editMessageText(TOKEN, {
        chatId: 42,
        messageId: 301,
        text: 'Proceed?\n\n✓ Selected: Yes',
        replyMarkup: { inline_keyboard: [] },
      })
    ).resolves.toBe(true);
    expect(callBody(fetchMock, 3)).toEqual({
      chat_id: 42,
      message_id: 301,
      text: 'Proceed?\n\n✓ Selected: Yes',
      reply_markup: { inline_keyboard: [] },
    });
  });
});
