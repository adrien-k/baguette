import { describe, it, expect, beforeEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { ensureTestClaudeConfig } from '../../test-utils/agent-configs.js';
import { useClaudeAgentStub } from '../../test-utils/agent-sdks.js';
import { registerIntegrationsService } from '../feathers/integrations.service.js';
import { registerUserTelegramSettingsService } from '../feathers/user-telegram-settings.service.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { registerUsersService } from '../feathers/users.service.js';
import { handleTelegramUpdate } from '../telegram-inbound.js';
import {
  handleTelegramAssistantMessage,
  handleTelegramTurnTerminal,
  resetTelegramDeliveryStateForTests,
  stopTelegramTyping,
} from '../telegram-turn-fallback.js';
import { setAgentTurnRunning, setAgentTurnTerminal } from '../agent-turn-patch.js';

const {
  sendMessageMock,
  sendChatActionMock,
  createForumTopicMock,
  editForumTopicMock,
  closeForumTopicMock,
  reopenForumTopicMock,
  answerCallbackQueryMock,
  editMessageReplyMarkupMock,
  editMessageTextMock,
} = vi.hoisted(() => ({
  sendMessageMock: vi.fn(),
  sendChatActionMock: vi.fn(),
  createForumTopicMock: vi.fn(),
  editForumTopicMock: vi.fn(),
  closeForumTopicMock: vi.fn(),
  reopenForumTopicMock: vi.fn(),
  answerCallbackQueryMock: vi.fn(),
  editMessageReplyMarkupMock: vi.fn(),
  editMessageTextMock: vi.fn(),
}));

vi.mock('../telegram.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendMessage: sendMessageMock,
    sendChatAction: sendChatActionMock,
    createForumTopic: createForumTopicMock,
    editForumTopic: editForumTopicMock,
    closeForumTopic: closeForumTopicMock,
    reopenForumTopic: reopenForumTopicMock,
    answerCallbackQuery: answerCallbackQueryMock,
    editMessageReplyMarkup: editMessageReplyMarkupMock,
    editMessageText: editMessageTextMock,
  };
});

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  };
});

const db = createTestDb();

let app;
let owner;
let integration;
let handleMessageCreated;

function makeUpdate({
  updateId = 1,
  chatId = 10001,
  text = 'Hello Baguette',
  threadId,
  from = { id: 555, username: 'alice_tg', first_name: 'Alice', is_bot: false },
} = {}) {
  const message = {
    message_id: updateId,
    chat: { id: chatId, type: 'private' },
    from,
    text,
  };
  if (threadId !== undefined) {
    message.message_thread_id = threadId;
  }
  return { update_id: updateId, message };
}

beforeEach(async () => {
  resetTelegramDeliveryStateForTests();
  sendMessageMock
    .mockReset()
    .mockResolvedValue({ message_id: 1, message_ids: [1], chat_id: 10001 });
  sendChatActionMock.mockReset().mockResolvedValue(true);
  createForumTopicMock.mockReset().mockResolvedValue({
    message_thread_id: 8001,
    name: 'New session',
    icon_color: 7322096,
  });
  editForumTopicMock.mockReset().mockResolvedValue(true);
  handleMessageCreated = vi.fn().mockResolvedValue(undefined);

  await db('users').insert({ github_id: 101, username: 'alice', status: 'approved', admin: 1 });
  owner = await db('users').where({ username: 'alice' }).first();

  const claudeConfigId = await ensureTestClaudeConfig(db, owner.id);
  await db('users')
    .where({ id: owner.id })
    .update({
      agent_default_config_id: claudeConfigId,
      agent_default_model: JSON.stringify({ model: 'sonnet', model_params: null }),
    });
  owner = await db('users').where({ id: owner.id }).first();

  app = feathers();
  app.set('db', db);
  registerUsersService(app);
  registerIntegrationsService(app);
  registerUserTelegramSettingsService(app);
  registerSessionsService(app);
  registerAgentsService(app);
  useClaudeAgentStub(app, { handleMessageCreated }, ['handleMessageCreated']);
  registerQueuedMessagesService(app);
  registerMessagesService(app);
  app.use(
    'tasks',
    { deleteSessionTasks: vi.fn().mockResolvedValue(undefined) },
    { methods: ['deleteSessionTasks'] }
  );
  closeForumTopicMock.mockReset().mockResolvedValue(true);
  reopenForumTopicMock.mockReset().mockResolvedValue(true);
  answerCallbackQueryMock.mockReset().mockResolvedValue(true);
  editMessageReplyMarkupMock.mockReset().mockResolvedValue(true);
  editMessageTextMock.mockReset().mockResolvedValue(true);
  await app.setup();

  const created = await app.service('integrations').create(
    {
      type: 'telegram',
      name: 'Personal Assistant',
      token: '123456:BOT_TOKEN',
    },
    { user: owner }
  );
  integration = await app.service('integrations').get(created.id, {});

  await app
    .service('user-telegram-settings')
    .patch('me', { telegram_username: '@alice_tg' }, { user: owner });
});

describe('handleTelegramUpdate — inbound session routing', () => {
  it('auto-creates a topic thread from the main chat, saves thread mapping, and sends typing action into it', async () => {
    const res = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 10, chatId: 10001, text: 'Build a landing page' })
    );

    expect(res.action).toBe('created');
    expect(res.session_id).toBeGreaterThan(0);

    expect(createForumTopicMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      name: 'Build a landing page',
      baseUrl: undefined,
    });
    expect(sendChatActionMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      action: 'typing',
      messageThreadId: 8001,
      baseUrl: undefined,
    });

    const session = await db('sessions').where({ id: res.session_id }).first();
    expect(Boolean(session.is_global)).toBe(true);
    expect(session.integration_id).toBe(integration.id);
    expect(session.initial_prompt).toBe('Build a landing page');
    expect(JSON.parse(session.integration_context_json)).toEqual({
      type: 'telegram',
      chat_id: '10001',
      chat_title: null,
      message_thread_id: 8001,
      telegram_user_id: 555,
      telegram_username: 'alice_tg',
      telegram_first_name: 'Alice',
      outbound_send_mode: 'all_messages',
    });

    // Auto-captures default_chat_id on private DM
    const userSettings = await app.service('user-telegram-settings').getForUser(owner.id);
    expect(userSettings.default_chat_id).toBe('10001');

    const builder = await db('agents').where({ session_id: session.id, is_primary: 1 }).first();
    expect(builder.agent_config_id).toBe(owner.agent_default_config_id);
    expect(builder.agent_sdk).toBe('claude');
    expect(builder.model).toBe('sonnet');

    const thread = await app
      .service('integrations')
      .getThreadSession(integration.id, '10001', '8001');
    expect(thread.session_id).toBe(session.id);

    // Renaming the session label automatically renames the Telegram forum topic
    await app
      .service('sessions')
      .patch(session.id, { label: 'Landing Page Build' }, { user: owner });
    await new Promise((r) => setTimeout(r, 20));
    expect(editForumTopicMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      messageThreadId: 8001,
      name: 'Landing Page Build',
      baseUrl: undefined,
    });
  });

  it('continues the same active session on follow-up messages inside the topic thread', async () => {
    const first = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 1, chatId: 10001, text: 'First prompt' })
    );
    createForumTopicMock.mockClear();
    const spy = vi.spyOn(app.service('sessions'), 'createDefaultBuilderMessage');

    const second = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 2, chatId: 10001, threadId: 8001, text: 'Follow up question' })
    );

    expect(createForumTopicMock).not.toHaveBeenCalled();
    expect(second).toEqual({ action: 'continued', session_id: first.session_id });
    expect(spy).toHaveBeenCalledWith(
      { id: first.session_id, content: 'Follow up question' },
      expect.objectContaining({ user: expect.objectContaining({ id: owner.id }) })
    );

    const userRows = await db('session_messages').where({
      session_id: first.session_id,
      type: 'user',
    });
    expect(userRows.some((r) => r.message_json.includes('Follow up question'))).toBe(true);
  });

  it('stores mcp outbound send mode when the first message is sparse-notify intent', async () => {
    const res = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        updateId: 40,
        chatId: 10002,
        text: 'Check all open sessions and send me a message if something needs my attention',
      })
    );
    expect(res.action).toBe('created');
    const session = await db('sessions').where({ id: res.session_id }).first();
    expect(JSON.parse(session.integration_context_json).outbound_send_mode).toBe('mcp');
  });

  it('upgrades an existing conversation to mcp send when a follow-up message is sparse-notify intent', async () => {
    const first = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 41, chatId: 10003, text: 'Hello, list my repos' })
    );
    const created = await db('sessions').where({ id: first.session_id }).first();
    expect(JSON.parse(created.integration_context_json).outbound_send_mode).toBe('all_messages');

    await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        updateId: 42,
        chatId: 10003,
        threadId: 8001,
        text: 'Now just ping me if anything needs attention',
      })
    );
    const updated = await db('sessions').where({ id: first.session_id }).first();
    expect(JSON.parse(updated.integration_context_json).outbound_send_mode).toBe('mcp');
  });

  it('routes different forum topics (message_thread_id) to separate sessions', async () => {
    const topicA = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 1, chatId: -100999, threadId: 42, text: 'Topic A task' })
    );
    const topicB = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 2, chatId: -100999, threadId: 99, text: 'Topic B task' })
    );
    const topicAFollowup = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 3, chatId: -100999, threadId: 42, text: 'More on topic A' })
    );

    expect(topicA.action).toBe('created');
    expect(topicB.action).toBe('created');
    expect(topicA.session_id).not.toBe(topicB.session_id);
    expect(topicAFollowup).toEqual({ action: 'continued', session_id: topicA.session_id });

    const sessionA = await db('sessions').where({ id: topicA.session_id }).first();
    expect(JSON.parse(sessionA.integration_context_json).message_thread_id).toBe(42);
  });

  it('starts a new session when the previously mapped thread session is archived', async () => {
    const first = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 1, chatId: 10001, text: 'Old task' })
    );
    await db('sessions')
      .where({ id: first.session_id })
      .update({ archived_at: new Date().toISOString(), status: 'archived' });

    const second = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ updateId: 2, chatId: 10001, text: 'Fresh task' })
    );

    expect(second.action).toBe('created');
    expect(second.session_id).not.toBe(first.session_id);
  });

  it('ignores bot messages and empty messages', async () => {
    const botRes = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ from: { id: 9, is_bot: true }, text: 'echo' })
    );
    const emptyRes = await handleTelegramUpdate(app, integration, makeUpdate({ text: '   ' }));

    expect(botRes.action).toBe('ignored');
    expect(emptyRes.action).toBe('ignored');
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(await db('sessions')).toHaveLength(0);
  });
});

describe('handleTelegramUpdate — bot commands and allowlist', () => {
  it('handles /id, /start, /new, /status, and /stop commands (including @botname forms)', async () => {
    // /id with thread
    await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 777, threadId: 12, text: '/id@personal_bot' })
    );
    expect(sendMessageMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '777',
        messageThreadId: 12,
        text: expect.stringContaining('Chat ID: 777'),
      })
    );
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain('Thread ID: 12');

    // /start without args
    await handleTelegramUpdate(app, integration, makeUpdate({ chatId: 777, text: '/start' }));
    const startReply = sendMessageMock.mock.calls.at(-1)[1].text;
    expect(startReply).toContain('Personal Assistant');
    expect(startReply).toContain('/status');
    expect(startReply).toContain('/stop');
    expect(startReply).toContain('/id');

    // /status with no active session
    await handleTelegramUpdate(app, integration, makeUpdate({ chatId: 777, text: '/status' }));
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain('No active Baguette session');

    // /stop with no active session
    await handleTelegramUpdate(app, integration, makeUpdate({ chatId: 777, text: '/stop' }));
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain(
      'No active Baguette session to stop.'
    );

    // /new <prompt> creates a new session immediately (auto-threaded into 8001)
    const createdViaNew = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 777, text: '/new Fix bug' })
    );
    expect(createdViaNew.action).toBe('created');
    const createdSession = await db('sessions').where({ id: createdViaNew.session_id }).first();
    expect(createdSession.initial_prompt).toBe('Fix bug');

    await db('sessions').where({ id: createdSession.id }).update({ label: 'Bug Fixer' });
    await db('agents')
      .where({ session_id: createdSession.id, is_primary: 1 })
      .update({ status: 'running' });

    // /status with active session inside thread 8001
    await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 777, threadId: 8001, text: '/status@personal_bot' })
    );
    const statusReply = sendMessageMock.mock.calls.at(-1)[1].text;
    expect(statusReply).toContain('Bug Fixer');
    expect(statusReply).toContain(`#${createdSession.id}`);
    expect(statusReply).toContain('running');
    expect(statusReply).toContain(`/integrations/${integration.id}/sessions/${createdSession.id}`);

    // /stop calls sessions.stop and replies inside thread 8001
    const stopSpy = vi.spyOn(app.service('sessions'), 'stop').mockResolvedValueOnce({ ok: true });
    await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 777, threadId: 8001, text: '/stop' })
    );
    expect(stopSpy).toHaveBeenCalledWith({ id: createdSession.id }, expect.anything());
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain(
      `Stopped session #${createdSession.id}`
    );

    // Falls back gracefully to flat chat when createForumTopic fails (e.g. Threaded Mode disabled)
    createForumTopicMock.mockRejectedValueOnce(new Error('Bad Request: the chat is not a forum'));
    const fallbackSession = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 778, text: 'Flat chat fallback prompt' })
    );
    expect(fallbackSession.action).toBe('created');
    const fallbackRow = await db('sessions').where({ id: fallbackSession.session_id }).first();
    expect(JSON.parse(fallbackRow.integration_context_json).message_thread_id).toBeNull();
    const flatThread = await app
      .service('integrations')
      .getThreadSession(integration.id, '778', '');
    expect(flatThread.session_id).toBe(fallbackSession.session_id);

    // /new without prompt clears thread and replies
    await handleTelegramUpdate(app, integration, makeUpdate({ chatId: 777, text: '/new' }));
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain('Started a fresh conversation.');
    expect(
      await app.service('integrations').getThreadSession(integration.id, '777', '')
    ).toBeNull();

    // /start <text> starts a session with <text>
    const viaStart = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 777, text: '/start Summarize PR #42' })
    );
    expect(viaStart.action).toBe('created');
    expect((await db('sessions').where({ id: viaStart.session_id }).first()).initial_prompt).toBe(
      'Summarize PR #42'
    );
  });

  it('ignores updates from unlinked or missing Telegram handles while allowing /id as plain text', async () => {
    const blockedUnknown = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        chatId: 99999,
        text: 'Let me in',
        from: { id: 888, username: 'stranger_tg', first_name: 'Stranger', is_bot: false },
      })
    );
    expect(blockedUnknown).toEqual({ action: 'ignored', reason: 'unauthorized_user' });

    const blockedNoUsername = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        chatId: 99999,
        text: 'No handle',
        from: { id: 889, first_name: 'Anon', is_bot: false },
      })
    );
    expect(blockedNoUsername).toEqual({ action: 'ignored', reason: 'missing_username' });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(sendChatActionMock).not.toHaveBeenCalled();
    expect(await db('sessions')).toHaveLength(0);

    // /id replies in clean plain text (no backticks) with chat ID, thread ID, and handle
    const idRes = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, threadId: 7, text: '/id@personal_bot' })
    );
    expect(idRes).toEqual({ action: 'command', command: 'id' });
    expect(sendMessageMock).toHaveBeenCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageThreadId: 7,
        text: 'Chat ID: 10001\nThread ID: 7\nHandle: @alice_tg',
      })
    );

    // Case-insensitive match across any chat ID for linked user
    const allowed = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        chatId: -100555,
        text: 'Allowed message from group',
        from: { id: 555, username: 'ALICE_TG', first_name: 'Alice', is_bot: false },
      })
    );
    expect(allowed.action).toBe('created');
  });

  it('handles /session by creating a Telegram topic thread and starting a session inside it', async () => {
    // Bare /session creates topic and sends ready prompt inside the new thread
    const bare = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, text: '/session' })
    );
    expect(bare).toEqual({ action: 'command', command: 'session', message_thread_id: 8001 });
    expect(createForumTopicMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      name: 'New session',
      baseUrl: undefined,
    });
    expect(sendMessageMock).toHaveBeenCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageThreadId: 8001,
        text: expect.stringContaining('New Baguette session thread created'),
      })
    );

    // /session <prompt> creates topic named after prompt and starts a session bound to that thread
    createForumTopicMock.mockResolvedValueOnce({
      message_thread_id: 8002,
      name: 'Fix login redirect bug',
      icon_color: 7322096,
    });
    const withPrompt = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, text: '/session Fix login redirect bug' })
    );
    expect(withPrompt.action).toBe('created');
    const session = await db('sessions').where({ id: withPrompt.session_id }).first();
    expect(JSON.parse(session.integration_context_json).message_thread_id).toBe(8002);
    const thread = await app
      .service('integrations')
      .getThreadSession(integration.id, '10001', '8002');
    expect(thread.session_id).toBe(session.id);

    // Graceful guidance when Threaded Mode is not enabled
    createForumTopicMock.mockRejectedValueOnce(new Error('Bad Request: the chat is not a forum'));
    const failed = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, text: '/session Wonky' })
    );
    expect(failed.action).toBe('command');
    expect(failed.command).toBe('session');
    expect(sendMessageMock.mock.calls.at(-1)[1].text).toContain('Threaded Mode');
  });

  it('uses per-user inbound SDK/model/params when configured and falls back to builder default otherwise', async () => {
    const [customConfigId] = await db('agent_configs').insert({
      user_id: owner.id,
      label: 'Fast Claude',
      sdk: 'claude',
    });
    await app.service('user-telegram-settings').patch(
      'me',
      {
        inbound_agent_config_id: customConfigId,
        inbound_model: { model: 'haiku', model_params: [{ id: 'effort', value: 'low' }] },
      },
      { user: owner }
    );

    const created = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 44444, text: 'Use custom inbound model' })
    );
    expect(created.action).toBe('created');
    const builder = await db('agents')
      .where({ session_id: created.session_id, is_primary: 1 })
      .first();
    expect(builder.agent_config_id).toBe(customConfigId);
    expect(builder.model).toBe('haiku');
    expect(JSON.parse(builder.model_params)).toEqual([{ id: 'effort', value: 'low' }]);
  });

  it('archives session and closes topic via /archive, and syncs archive/unarchive from Baguette', async () => {
    closeForumTopicMock.mockResolvedValue(true);
    reopenForumTopicMock.mockResolvedValue(true);

    // /archive outside a topic thread explains that it must be used inside a thread
    const mainChatArchive = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, text: '/archive' })
    );
    expect(mainChatArchive).toEqual({ action: 'command', command: 'archive', session_id: null });
    expect(closeForumTopicMock).not.toHaveBeenCalled();

    // Start a session in an auto-created topic thread
    const created = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, text: 'Session to archive' })
    );
    expect(created.action).toBe('created');
    const threadId = 8001;

    // /archive inside the topic thread archives the session, confirms, and closes the topic
    const archivedViaCmd = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({ chatId: 10001, threadId, text: '/archive' })
    );
    expect(archivedViaCmd).toEqual({
      action: 'command',
      command: 'archive',
      session_id: created.session_id,
    });
    const archivedRow = await db('sessions').where({ id: created.session_id }).first();
    expect(archivedRow.archived_at).toBeTruthy();
    expect(sendMessageMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageThreadId: threadId,
        text: `Archived session #${created.session_id}.`,
      })
    );
    expect(closeForumTopicMock).toHaveBeenCalledTimes(1);
    expect(closeForumTopicMock).toHaveBeenLastCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      messageThreadId: threadId,
      baseUrl: undefined,
    });

    // Restoring via Baguette sessions service reopens the topic
    await app.service('sessions').restore({ id: created.session_id }, { user: owner });
    await vi.waitFor(() => {
      expect(reopenForumTopicMock).toHaveBeenCalledTimes(1);
    });
    expect(reopenForumTopicMock).toHaveBeenLastCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      messageThreadId: threadId,
      baseUrl: undefined,
    });

    // Archiving via Baguette sessions service closes the topic
    await app.service('sessions').archive({ id: created.session_id }, { user: owner });
    await vi.waitFor(() => {
      expect(closeForumTopicMock).toHaveBeenCalledTimes(2);
    });
    expect(closeForumTopicMock).toHaveBeenLastCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      messageThreadId: threadId,
      baseUrl: undefined,
    });
  });
});

describe('Telegram turn-end fallback (setAgentTurnTerminal / handleTelegramTurnTerminal)', () => {
  async function createTelegramSession({
    threadId = null,
    outboundSendMode = 'all_messages',
  } = {}) {
    const sessionId = await insertTestSession(db, {
      user_id: owner.id,
      is_global: true,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      short_id: `tg${Math.random().toString(36).slice(2, 6)}`,
      initial_prompt: 'Telegram task',
      status: 'running',
      integration_id: integration.id,
      integration_context_json: JSON.stringify({
        type: 'telegram',
        chat_id: '10001',
        message_thread_id: threadId,
        outbound_send_mode: outboundSendMode,
      }),
    });
    const primary = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
    await db('agents')
      .where({ id: primary.id })
      .update({ status: 'running', active_turn_id: 1, current_turn_id: 1 });
    return { sessionId, primaryId: primary.id };
  }

  it('sends the last assistant text on completed turn when TelegramSendMessage was not called', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 55 });

    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        blocks: [{ type: 'text', text: 'Here is the final answer from Baguette.' }],
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'completed');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      text: 'Here is the final answer from Baguette.',
      messageThreadId: 55,
      baseUrl: undefined,
    });
  });

  it('converts assistant markdown to clean plain text in turn-end fallback', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 55 });

    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        blocks: [
          {
            type: 'text',
            text: '### Summary\nHere is what I did in *This chat*:\n* **Task 1**: Fixed `bug`\n* **Task 2**: See [docs](https://baguette.test)',
          },
        ],
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'completed');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      text: 'Summary\nHere is what I did in This chat:\n• Task 1: Fixed bug\n• Task 2: See docs (https://baguette.test)',
      messageThreadId: 55,
      baseUrl: undefined,
    });
  });

  it('always delivers final assistant text at turn end regardless of tool calls in the turn', async () => {
    const { sessionId, primaryId } = await createTelegramSession();

    await db('session_messages').insert([
      {
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'tool_call',
        tool_call_id: 'call-sample-1',
        tool_status: 'completed',
        message_json: JSON.stringify({
          type: 'tool_call',
          id: 'call-sample-1',
          kind: 'mcp',
          name: 'mcp__baguette__ListRepos',
          status: 'completed',
          args: {},
          result: { status: 'ok', repos: [] },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      },
      {
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Done with repos check!' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      },
    ]);

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'completed');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith('123456:BOT_TOKEN', {
      chatId: '10001',
      text: 'Done with repos check!',
      messageThreadId: undefined,
      baseUrl: undefined,
    });
  });

  it('sends an error notice with session link on failed turns', async () => {
    const { sessionId, primaryId } = await createTelegramSession();

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'failed', {
      error_message: 'Rate limit exceeded',
    });

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sent = sendMessageMock.mock.calls[0][1].text;
    expect(sent).toContain('⚠️ Turn failed: Rate limit exceeded');
    expect(sent).toContain(`/integrations/${integration.id}/sessions/${sessionId}`);
  });

  it('sends AskUserQuestions prompt or waiting notice on approval turns and ignores stopped turns', async () => {
    const { sessionId, primaryId } = await createTelegramSession();

    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'ask-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'ask-1',
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: {
          questions: [
            {
              question: 'Which environment should I deploy to?',
              options: [{ label: 'Staging' }, { label: 'Production' }],
            },
          ],
        },
        result: { status: 'ok', error_message: null },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const approvalCall = sendMessageMock.mock.calls[0][1];
    const approvalText = approvalCall.text;
    expect(approvalText).toContain('Which environment should I deploy to?');
    expect(approvalText).toContain('• Staging');
    expect(approvalText).toContain(`/integrations/${integration.id}/sessions/${sessionId}`);
    expect(approvalCall.replyMarkup?.inline_keyboard).toHaveLength(2);
    expect(approvalCall.replyMarkup.inline_keyboard[0][0].text).toBe('Staging');
    expect(approvalCall.replyMarkup.inline_keyboard[1][0].text).toBe('Production');

    sendMessageMock.mockClear();
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 2 }, owner.id, 'stopped');
    expect(sendMessageMock).not.toHaveBeenCalled();

    // Non-primary agent does not trigger Telegram fallback
    await handleTelegramTurnTerminal(
      app,
      { id: 999, session_id: sessionId, is_primary: 0, agent_type: 'subagent' },
      owner.id,
      { status: 'completed', active_turn_id: 1 }
    );
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('streams assistant messages as they arrive without duplicating at turn end, and keeps typing indicator alive while running', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, primaryId } = await createTelegramSession({ threadId: 77 });
      const session = await db('sessions').where({ id: sessionId }).first();
      const agent = await db('agents').where({ id: primaryId }).first();

      await setAgentTurnRunning(app, agent, owner.id);
      expect(sendChatActionMock).toHaveBeenCalledTimes(1);
      expect(sendChatActionMock).toHaveBeenLastCalledWith('123456:BOT_TOKEN', {
        chatId: '10001',
        action: 'typing',
        messageThreadId: 77,
        baseUrl: undefined,
      });

      // Periodic typing heartbeat fires while turn is running
      await vi.advanceTimersByTimeAsync(4100);
      expect(sendChatActionMock).toHaveBeenCalledTimes(2);

      // First assistant message arrives mid-turn (e.g. before a tool call)
      const [msgId1] = await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: '**Checking** the repo now...' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });
      await handleTelegramAssistantMessage(app, session, agent, msgId1, {
        type: 'assistant',
        blocks: [{ type: 'text', text: '**Checking** the repo now...' }],
      });

      expect(sendMessageMock).toHaveBeenCalledTimes(1);
      expect(sendMessageMock).toHaveBeenLastCalledWith('123456:BOT_TOKEN', {
        chatId: '10001',
        text: 'Checking the repo now...',
        messageThreadId: 77,
        baseUrl: undefined,
      });
      // Re-triggers typing immediately after sendMessage because turn is still running
      expect(sendChatActionMock).toHaveBeenCalledTimes(3);

      // Final assistant message arrives at turn end
      const [msgId2] = await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'All done!' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });
      await handleTelegramAssistantMessage(app, session, agent, msgId2, {
        type: 'assistant',
        blocks: [{ type: 'text', text: 'All done!' }],
      });
      expect(sendMessageMock).toHaveBeenCalledTimes(2);

      // Terminal completed hook stops typing and does NOT re-send msgId2
      await setAgentTurnTerminal(app, { ...agent, active_turn_id: 1 }, owner.id, 'completed');
      expect(sendMessageMock).toHaveBeenCalledTimes(2);

      const callsAfterStop = sendChatActionMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sendChatActionMock).toHaveBeenCalledTimes(callsAfterStop);
    } finally {
      stopTelegramTyping(1);
      vi.useRealTimers();
    }
  });

  it('does not auto-forward assistant messages when this conversation is in mcp send mode', async () => {
    const { sessionId, primaryId } = await createTelegramSession({
      threadId: 88,
      outboundSendMode: 'mcp',
    });
    const session = await db('sessions').where({ id: sessionId }).first();
    const agent = await db('agents').where({ id: primaryId }).first();

    const [msgId] = await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        blocks: [{ type: 'text', text: 'Checked all sessions. Nothing needs you.' }],
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await handleTelegramAssistantMessage(app, session, agent, msgId, {
      type: 'assistant',
      blocks: [{ type: 'text', text: 'Checked all sessions. Nothing needs you.' }],
    });
    expect(sendMessageMock).not.toHaveBeenCalled();

    await setAgentTurnTerminal(app, { ...agent, active_turn_id: 1 }, owner.id, 'completed');
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('still delivers AskUserQuestions and failed-turn notices in mcp send mode', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ outboundSendMode: 'mcp' });

    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'ask-mcp-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'ask-mcp-1',
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: {
          questions: [
            {
              question: 'Should I stop the looping session?',
              options: [{ label: 'Yes' }, { label: 'No' }],
            },
          ],
        },
        result: { status: 'ok', error_message: null },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock.mock.calls[0][1].text).toContain('Should I stop the looping session?');

    sendMessageMock.mockClear();
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 2 }, owner.id, 'failed', {
      error_message: 'Model overloaded',
    });
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock.mock.calls[0][1].text).toContain('⚠️ Turn failed: Model overloaded');
  });

  it('handles single-select and multi-select AskUserQuestions inline button callback_query responses', async () => {
    // 1. Single-select question
    const { sessionId: singleSessionId, primaryId: singlePrimaryId } = await createTelegramSession({
      threadId: 91,
    });
    const [singleRowId] = await db('session_messages').insert({
      session_id: singleSessionId,
      agent_id: singlePrimaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'ask-single-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'ask-single-1',
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: {
          questions: [
            {
              header: 'Target',
              question: 'Deploy target?',
              options: [{ label: 'Staging' }, { label: 'Production' }],
            },
          ],
        },
        result: { status: 'ok', error_message: null },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 501, message_ids: [501], chat_id: 10001 });
    await setAgentTurnTerminal(
      app,
      { id: singlePrimaryId, active_turn_id: 1 },
      owner.id,
      'approval'
    );

    const singleMarkup = sendMessageMock.mock.calls[0][1].replyMarkup;
    expect(singleMarkup.inline_keyboard).toHaveLength(2);
    const prodCallbackData = singleMarkup.inline_keyboard[1][0].callback_data;

    // Unauthorized callback_query is rejected
    const unauthCb = await handleTelegramUpdate(app, integration, {
      update_id: 9001,
      callback_query: {
        id: 'cb-unauth',
        from: { id: 999, username: 'stranger_tg', is_bot: false },
        data: prodCallbackData,
        message: { message_id: 501, chat: { id: 10001 }, message_thread_id: 91 },
      },
    });
    expect(unauthCb).toEqual({ action: 'ignored', reason: 'unauthorized_user' });
    expect(answerCallbackQueryMock).toHaveBeenCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-unauth', showAlert: true })
    );

    // Authorized user clicks Production
    const singleCbRes = await handleTelegramUpdate(app, integration, {
      update_id: 9002,
      callback_query: {
        id: 'cb-single',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: prodCallbackData,
        message: { message_id: 501, chat: { id: 10001 }, message_thread_id: 91 },
      },
    });
    expect(singleCbRes).toEqual({
      action: 'ask_user_answered',
      session_id: singleSessionId,
      answers: [{ question: 'Deploy target?', value: 'Production' }],
    });
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-single', text: 'Selected: Production' })
    );
    expect(editMessageTextMock).toHaveBeenCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 501,
        text: expect.stringContaining('✓ Selected: Production'),
        replyMarkup: { inline_keyboard: [] },
      })
    );
    const singleUserMsgs = await db('session_messages')
      .where({ session_id: singleSessionId, type: 'user', subtype: 'ask_user_answer' })
      .orderBy('id', 'asc');
    expect(singleUserMsgs).toHaveLength(1);
    expect(JSON.parse(singleUserMsgs[0].message_json)).toMatchObject({
      subtype: 'ask_user_answer',
      content: 'Target: Production',
      answers: [{ question: 'Deploy target?', value: 'Production' }],
    });

    // 2. Multi-select question
    sendMessageMock.mockClear();
    answerCallbackQueryMock.mockClear();
    editMessageTextMock.mockClear();
    const { sessionId: multiSessionId, primaryId: multiPrimaryId } = await createTelegramSession({
      threadId: 92,
    });
    await db('session_messages').insert({
      session_id: multiSessionId,
      agent_id: multiPrimaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: `ask-multi-${singleRowId}`,
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: `ask-multi-${singleRowId}`,
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: {
          questions: [
            {
              header: 'Checks',
              question: 'Which checks should run?',
              multiSelect: true,
              options: [{ label: 'Lint' }, { label: 'Unit' }, { label: 'E2E' }],
            },
          ],
        },
        result: { status: 'ok', error_message: null },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 601, message_ids: [601], chat_id: 10001 });
    await setAgentTurnTerminal(
      app,
      { id: multiPrimaryId, active_turn_id: 1 },
      owner.id,
      'approval'
    );

    const multiMarkup = sendMessageMock.mock.calls[0][1].replyMarkup;
    expect(multiMarkup.inline_keyboard).toHaveLength(4);
    expect(multiMarkup.inline_keyboard[0][0].text).toBe('☐ Lint');
    expect(multiMarkup.inline_keyboard[3][0].text).toBe('✅ Done');

    // Toggle Lint and E2E
    const lintData = multiMarkup.inline_keyboard[0][0].callback_data;
    const e2eData = multiMarkup.inline_keyboard[2][0].callback_data;
    const doneData = multiMarkup.inline_keyboard[3][0].callback_data;

    const t1 = await handleTelegramUpdate(app, integration, {
      update_id: 9003,
      callback_query: {
        id: 'cb-m1',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: lintData,
        message: { message_id: 601, chat: { id: 10001 }, message_thread_id: 92 },
      },
    });
    expect(t1).toEqual({
      action: 'ask_user_toggled',
      session_id: multiSessionId,
      question_index: 0,
    });
    expect(editMessageReplyMarkupMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 601,
        replyMarkup: expect.objectContaining({
          inline_keyboard: expect.arrayContaining([
            [expect.objectContaining({ text: '☑️ Lint' })],
            [expect.objectContaining({ text: '☐ Unit' })],
            [expect.objectContaining({ text: '✅ Done (1 selected)' })],
          ]),
        }),
      })
    );

    await handleTelegramUpdate(app, integration, {
      update_id: 9004,
      callback_query: {
        id: 'cb-m2',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: e2eData,
        message: { message_id: 601, chat: { id: 10001 }, message_thread_id: 92 },
      },
    });

    const doneRes = await handleTelegramUpdate(app, integration, {
      update_id: 9005,
      callback_query: {
        id: 'cb-done',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: doneData,
        message: { message_id: 601, chat: { id: 10001 }, message_thread_id: 92 },
      },
    });
    expect(doneRes).toEqual({
      action: 'ask_user_answered',
      session_id: multiSessionId,
      answers: [{ question: 'Which checks should run?', value: 'Lint, E2E' }],
    });
    const multiUserMsgs = await db('session_messages')
      .where({ session_id: multiSessionId, type: 'user', subtype: 'ask_user_answer' })
      .orderBy('id', 'asc');
    expect(multiUserMsgs).toHaveLength(1);
    expect(JSON.parse(multiUserMsgs[0].message_json)).toMatchObject({
      subtype: 'ask_user_answer',
      content: 'Checks: Lint, E2E',
      answers: [{ question: 'Which checks should run?', value: 'Lint, E2E' }],
    });
  });

  it('does not re-run GitPush from Telegram after the web UI already resolved it', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 94 });
    const reqId = 'req-gp-already-1';
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'gp-call-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'gp-call-1',
        kind: 'mcp',
        name: 'mcp__baguette__GitPush',
        status: 'completed',
        args: { branch: 'main' },
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_push_approval',
                request_id: reqId,
                target_branch: 'main',
                reason: 'Publish the session branch',
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 706, message_ids: [706], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');
    const call = sendMessageMock.mock.calls[0][1];
    expect(call.text).toContain('GitPush approval requested');
    const approveBtn = call.replyMarkup.inline_keyboard[0][0];

    await app
      .service('sessions')
      .recordGitPushApprovalOutcome(
        { id: sessionId, request_id: reqId, outcome: 'canceled' },
        { user: owner }
      );

    const pushSpy = vi.spyOn(app.service('sessions'), 'push');
    const res = await handleTelegramUpdate(app, integration, {
      update_id: 9106,
      callback_query: {
        id: 'cb-gp-already',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: approveBtn.callback_data,
        message: { message_id: 706, chat: { id: 10001 }, message_thread_id: 94 },
      },
    });
    expect(res).toEqual({
      action: 'git_push_resolved',
      session_id: sessionId,
      request_id: reqId,
      approval_outcome: 'canceled',
    });
    expect(pushSpy).not.toHaveBeenCalled();
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-gp-already', text: 'Already resolved' })
    );
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        text: expect.stringContaining('✓ Already resolved (canceled)'),
      })
    );
    pushSpy.mockRestore();
  });

  it('renders RequestMcpServer approval with Approve/Reject inline buttons and resolves reject callback_query', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 97 });
    const reqId = 'req-mcp-reject-1';
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'mcp-call-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'mcp-call-1',
        kind: 'mcp',
        name: 'mcp__baguette__RequestMcpServer',
        status: 'completed',
        args: { name: 'docs' },
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_mcp_server_approval',
                request_id: reqId,
                server_id: 42,
                name: 'docs',
                transport: 'http',
                url: 'https://example.com/mcp',
                reason: 'Need docs lookup for this task',
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 703, message_ids: [703], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const call = sendMessageMock.mock.calls[0][1];
    expect(call.text).toContain('RequestMcpServer approval requested');
    expect(call.text).toContain('• Server: docs');
    expect(call.text).toContain('• Reason: Need docs lookup');
    expect(call.replyMarkup?.inline_keyboard?.[0]).toHaveLength(2);
    const rejectBtn = call.replyMarkup.inline_keyboard[0][1];

    const rejectRes = await handleTelegramUpdate(app, integration, {
      update_id: 9103,
      callback_query: {
        id: 'cb-mcp-reject',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: rejectBtn.callback_data,
        message: { message_id: 703, chat: { id: 10001 }, message_thread_id: 97 },
      },
    });
    expect(rejectRes).toEqual({
      action: 'request_mcp_server_resolved',
      session_id: sessionId,
      request_id: reqId,
      approval_outcome: 'rejected',
    });
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 703,
        text: expect.stringContaining('✗ Rejected'),
      })
    );
  });

  it('renders CreateAgentMessage approval with Accept/Deny buttons and resolves deny callback_query', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 98 });
    const reqId = 'req-sa-deny-1';
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'sa-call-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'sa-call-1',
        kind: 'mcp',
        name: 'mcp__baguette__CreateAgentMessage',
        status: 'completed',
        args: { session_id: 99, text: 'Hello target' },
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_session_action_approval',
                request_id: reqId,
                tool: 'CreateAgentMessage',
                summary: 'Send message to session #99',
                target_session_id: 99,
                target_session_label: 'Target session',
                pending_action: {
                  tool: 'CreateAgentMessage',
                  session_id: 99,
                  text: 'Hello target',
                },
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 704, message_ids: [704], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const call = sendMessageMock.mock.calls[0][1];
    expect(call.text).toContain('CreateAgentMessage approval requested');
    expect(call.text).toContain('• Action: Send message to session #99');
    expect(call.replyMarkup?.inline_keyboard?.[0]).toHaveLength(2);
    const denyBtn = call.replyMarkup.inline_keyboard[0][1];
    expect(denyBtn.text).toBe('❌ Deny');

    const denyRes = await handleTelegramUpdate(app, integration, {
      update_id: 9104,
      callback_query: {
        id: 'cb-sa-deny',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: denyBtn.callback_data,
        message: { message_id: 704, chat: { id: 10001 }, message_thread_id: 98 },
      },
    });
    expect(denyRes).toEqual({
      action: 'session_action_resolved',
      session_id: sessionId,
      request_id: reqId,
      tool: 'CreateAgentMessage',
      approval_outcome: 'denied',
    });
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-sa-deny', text: 'Action denied' })
    );
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 704,
        text: expect.stringContaining('✗ Denied'),
        replyMarkup: { inline_keyboard: [] },
      })
    );
  });

  it('CreateAgentMessage Telegram callback reports already resolved when the web UI decided first', async () => {
    const { sessionId, primaryId } = await createTelegramSession({ threadId: 99 });
    const reqId = 'req-sa-already-1';
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'sa-call-2',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'sa-call-2',
        kind: 'mcp',
        name: 'mcp__baguette__CreateAgentMessage',
        status: 'completed',
        args: { session_id: 99, text: 'Hello target' },
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_session_action_approval',
                request_id: reqId,
                tool: 'CreateAgentMessage',
                summary: 'Send message to session #99',
                target_session_id: 99,
                pending_action: {
                  tool: 'CreateAgentMessage',
                  session_id: 99,
                  text: 'Hello target',
                },
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 705, message_ids: [705], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, owner.id, 'approval');
    const acceptBtn = sendMessageMock.mock.calls[0][1].replyMarkup.inline_keyboard[0][0];

    await app
      .service('sessions')
      .resolveMcpActionApproval(
        { id: sessionId, request_id: reqId, decision: 'deny' },
        { user: owner }
      );

    const alreadyRes = await handleTelegramUpdate(app, integration, {
      update_id: 9105,
      callback_query: {
        id: 'cb-sa-already',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: acceptBtn.callback_data,
        message: { message_id: 705, chat: { id: 10001 }, message_thread_id: 99 },
      },
    });
    expect(alreadyRes.approval_outcome).toBe('denied');
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-sa-already', text: 'Already resolved' })
    );
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        text: expect.stringContaining('✓ Already resolved (denied)'),
      })
    );
  });

  it('renders CreateSession approval with Approve/Reject inline buttons and resolves callback_query', async () => {
    const configRow = await db('agent_configs').where({ user_id: owner.id }).first();

    // 1. Reject flow on a repo CreateSession approval
    const { sessionId: s1, primaryId: p1 } = await createTelegramSession({ threadId: 95 });
    const reqId1 = 'req-cs-reject-1';
    await db('session_messages').insert({
      session_id: s1,
      agent_id: p1,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'cs-call-1',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'cs-call-1',
        kind: 'mcp',
        name: 'mcp__baguette__CreateSession',
        status: 'completed',
        args: {},
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_create_session_approval',
                request_id: reqId1,
                is_global: false,
                repo_full_name: 'acme/web-app',
                base_branch: 'main',
                agent_sdk: 'claude',
                agent_config_id: configRow.id,
                model: 'sonnet',
                initial_prompt: 'Fix the failing header test',
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 701, message_ids: [701], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: p1, active_turn_id: 1 }, owner.id, 'approval');

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const call1 = sendMessageMock.mock.calls[0][1];
    expect(call1.text).toContain('CreateSession approval requested');
    expect(call1.text).toContain('• Repo: acme/web-app (base: main)');
    expect(call1.text).toContain('• Model: claude / sonnet');
    expect(call1.text).toContain('• Prompt: Fix the failing header test');
    expect(call1.replyMarkup?.inline_keyboard?.[0]).toHaveLength(2);
    const rejectBtn = call1.replyMarkup.inline_keyboard[0][1];
    expect(rejectBtn.text).toBe('❌ Reject');

    const rejectRes = await handleTelegramUpdate(app, integration, {
      update_id: 9101,
      callback_query: {
        id: 'cb-cs-reject',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: rejectBtn.callback_data,
        message: { message_id: 701, chat: { id: 10001 }, message_thread_id: 95 },
      },
    });
    expect(rejectRes).toEqual({
      action: 'create_session_resolved',
      session_id: s1,
      request_id: reqId1,
      approval_outcome: 'canceled',
      created_session_id: null,
    });
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-cs-reject', text: 'Session rejected' })
    );
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 701,
        text: expect.stringContaining('✗ Rejected'),
        replyMarkup: { inline_keyboard: [] },
      })
    );

    // 2. Approve flow on a global CreateSession approval
    sendMessageMock.mockClear();
    answerCallbackQueryMock.mockClear();
    editMessageTextMock.mockClear();
    const { sessionId: s2, primaryId: p2 } = await createTelegramSession({ threadId: 96 });
    const reqId2 = 'req-cs-approve-1';
    await db('session_messages').insert({
      session_id: s2,
      agent_id: p2,
      turn_id: 1,
      type: 'tool_call',
      tool_call_id: 'cs-call-2',
      tool_status: 'completed',
      message_json: JSON.stringify({
        type: 'tool_call',
        id: 'cs-call-2',
        kind: 'mcp',
        name: 'mcp__baguette__CreateSession',
        status: 'completed',
        args: {},
        result: {
          status: 'ok',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approval_requested: true,
                status: 'awaiting_create_session_approval',
                request_id: reqId2,
                is_global: true,
                agent_sdk: 'claude',
                agent_config_id: configRow.id,
                model: 'sonnet',
                initial_prompt: 'Research topic in background',
              }),
            },
          ],
        },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    sendMessageMock.mockResolvedValueOnce({ message_id: 702, message_ids: [702], chat_id: 10001 });
    await setAgentTurnTerminal(app, { id: p2, active_turn_id: 1 }, owner.id, 'approval');

    const call2 = sendMessageMock.mock.calls[0][1];
    expect(call2.text).toContain('• Type: Global session');
    const approveBtn = call2.replyMarkup.inline_keyboard[0][0];
    expect(approveBtn.text).toBe('✅ Approve');

    const approveRes = await handleTelegramUpdate(app, integration, {
      update_id: 9102,
      callback_query: {
        id: 'cb-cs-approve',
        from: { id: 555, username: 'alice_tg', is_bot: false },
        data: approveBtn.callback_data,
        message: { message_id: 702, chat: { id: 10001 }, message_thread_id: 96 },
      },
    });
    expect(approveRes).toMatchObject({
      action: 'create_session_resolved',
      session_id: s2,
      request_id: reqId2,
      approval_outcome: 'created',
    });
    expect(approveRes.created_session_id).toBeTypeOf('number');
    expect(answerCallbackQueryMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({ callbackQueryId: 'cb-cs-approve', text: 'Session approved' })
    );
    expect(editMessageTextMock).toHaveBeenLastCalledWith(
      '123456:BOT_TOKEN',
      expect.objectContaining({
        chatId: '10001',
        messageId: 702,
        text: expect.stringContaining(`✓ Approved (Session #${approveRes.created_session_id})`),
        replyMarkup: { inline_keyboard: [] },
      })
    );
  });

  it('rejects revoked and pending users for both messages and callback queries', async () => {
    for (const status of ['revoked', 'pending']) {
      await db('users').where({ id: owner.id }).update({ status });

      const msgRes = await handleTelegramUpdate(
        app,
        integration,
        makeUpdate({ updateId: 9201, text: '/status' })
      );
      expect(msgRes).toMatchObject({ action: 'ignored', reason: 'unauthorized_user' });
      expect(sendMessageMock).not.toHaveBeenCalled();

      const cbRes = await handleTelegramUpdate(app, integration, {
        update_id: 9202,
        callback_query: {
          id: `cb-${status}`,
          from: { id: 555, username: 'alice_tg', is_bot: false },
          data: 'ask:1:0:a',
          message: { message_id: 10, chat: { id: 10001 } },
        },
      });
      expect(cbRes).toMatchObject({ action: 'ignored', reason: 'unauthorized_user' });
      expect(answerCallbackQueryMock).toHaveBeenCalledWith(
        '123456:BOT_TOKEN',
        expect.objectContaining({
          callbackQueryId: `cb-${status}`,
          showAlert: true,
        })
      );

      // Must not pin telegram_user_id for unapproved users
      const settings = await app.service('user-telegram-settings').getForUser(owner.id);
      expect(settings.telegram_user_id).toBeNull();
    }
  });

  it('pins telegram_user_id on first authorized message, rejects spoofed from.id, and resets on handle change', async () => {
    // First authorized message from id=555 pins telegram_user_id='555'
    const firstRes = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        updateId: 9301,
        text: '/start',
        from: { id: 555, username: 'alice_tg', is_bot: false },
      })
    );
    expect(firstRes).toMatchObject({ action: 'command', command: 'start' });
    const afterFirst = await app.service('user-telegram-settings').getForUser(owner.id);
    expect(afterFirst.telegram_user_id).toBe('555');

    // Attacker with different from.id=999 but same @username is rejected
    const spoofRes = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        updateId: 9302,
        text: 'Run rm -rf',
        from: { id: 999, username: 'alice_tg', is_bot: false },
      })
    );
    expect(spoofRes).toMatchObject({ action: 'ignored', reason: 'unauthorized_user' });

    // Changing telegram_username resets telegram_user_id so the new handle can pin its new from.id
    await app
      .service('user-telegram-settings')
      .patch('me', { telegram_username: 'alice_tg_v2' }, { user: owner, provider: 'rest' });
    const afterChange = await app.service('user-telegram-settings').getForUser(owner.id);
    expect(afterChange.telegram_user_id).toBeNull();

    const newHandleRes = await handleTelegramUpdate(
      app,
      integration,
      makeUpdate({
        updateId: 9303,
        text: '/start',
        from: { id: 777, username: 'alice_tg_v2', is_bot: false },
      })
    );
    expect(newHandleRes).toMatchObject({ action: 'command', command: 'start' });
    const afterRepin = await app.service('user-telegram-settings').getForUser(owner.id);
    expect(afterRepin.telegram_user_id).toBe('777');
  });
});
