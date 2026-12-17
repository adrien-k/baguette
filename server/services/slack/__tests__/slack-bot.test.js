/**
 * The Slack bot end to end: events in, the owner's global session created or messaged, answers posted
 * back to the right thread. Real (migrated) database; only Slack and session creation are mocked.
 */
import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../../test-utils/db.js';

const slack = vi.hoisted(() => ({
  deleteMessage: vi.fn(),
  getChannelHistory: vi.fn(),
  getChannelInfo: vi.fn(),
  getMessageFiles: vi.fn(),
  getThreadReplies: vi.fn(),
  getUserInfo: vi.fn(),
  postEphemeral: vi.fn(),
  postMarkdown: vi.fn(),
  postMessage: vi.fn(),
  setAgentSessionStatus: vi.fn(),
  setThreadStatus: vi.fn(),
  updateMessage: vi.fn(),
}));
vi.mock('../slack.js', async (importOriginal) => ({ ...(await importOriginal()), ...slack }));

const sessionTool = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../mcp/tools/create-session.js', () => ({
  createCreateSessionTool: sessionTool.create,
}));

import { createSlackBot } from '../slack-bot.js';
import { resetSlackUserCache } from '../slack-users.js';
import {
  decryptedApp,
  insertGlobalSession,
  insertAssistantMessage,
  insertSlackApp,
  insertThread,
  insertUser,
  linkSlackUser,
  slackTestApp,
} from '../../__tests__/slack-test-helpers.js';

const db = createTestDb();

const PEOPLE = { UOWNER: 'Jan', USTRANGER: 'Eva', UFRIEND: 'Tom' };

let eventCounter = 0;
const tag = (overrides = {}) => ({
  event_id: `Ev${(eventCounter += 1)}`,
  event: {
    type: 'app_mention',
    user: 'UOWNER',
    channel: 'C1',
    ts: '5.5',
    text: '<@UBOT> fix the login test',
    ...overrides,
  },
});
const talk = (overrides = {}) => ({
  event_id: `Ev${(eventCounter += 1)}`,
  event: {
    type: 'message',
    channel_type: 'channel',
    user: 'UOWNER',
    channel: 'C1',
    ts: '6.6',
    thread_ts: '5.5',
    text: 'also add tests',
    ...overrides,
  },
});
const addressedTalk = (overrides = {}) =>
  tag({
    thread_ts: '5.5',
    ts: '6.6',
    text: '<@UBOT> also add tests',
    ...overrides,
  });
const dm = (overrides = {}) => ({
  event_id: `Ev${(eventCounter += 1)}`,
  event: {
    type: 'message',
    channel_type: 'im',
    user: 'UOWNER',
    channel: 'D1',
    ts: '5.5',
    text: 'fix the login test',
    ...overrides,
  },
});

/** An owner linked to Slack, a bot, and a stand-in for the CreateSession tool. */
async function world({ linked = true, createFails = null } = {}) {
  const ownerId = await insertUser(db);
  const appId = await insertSlackApp(db);
  if (linked) await linkSlackUser(db, appId, 'UOWNER', ownerId);
  const slackApp = decryptedApp({ id: appId });

  const messages = [];
  const queued = [];
  const sessions = new EventEmitter();
  sessions.stop = vi.fn().mockResolvedValue({ ok: true });
  sessions.patch = vi.fn(async (id, data) => {
    await db('sessions').where({ id }).update(data);
    const row = await db('sessions').where({ id }).first();
    sessions.emit('patched', row);
    return row;
  });
  const services = {
    'admin/slack': { find: async () => [slackApp], get: async () => slackApp },
    integrations: {
      setThreadSession: async (integrationId, channelId, threadTs, sessionId) => {
        const now = new Date().toISOString();
        await db('integration_threads')
          .insert({
            integration_id: integrationId,
            session_id: sessionId,
            external_chat_id: channelId,
            external_thread_id: String(threadTs),
            created_at: now,
            updated_at: now,
          })
          .onConflict(['integration_id', 'external_chat_id', 'external_thread_id'])
          .merge({ session_id: sessionId, updated_at: now });
      },
    },
    users: { get: async (id) => db('users').where({ id }).first() },
    messages: {
      create: vi.fn(async (data, params) => {
        messages.push({ data, params });
        return data;
      }),
    },
    'queued-messages': {
      create: vi.fn(async (data, params) => {
        queued.push({ data, params });
        return data;
      }),
    },
    sessions,
  };
  const real = slackTestApp(db);
  const app = {
    get: () => db,
    service: (name) => services[name] ?? real.service(name),
  };

  const toolCalls = [];
  sessionTool.create.mockImplementation((context) => ({
    handler: async (args) => {
      toolCalls.push({ context, args });
      if (createFails) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: createFails }) }],
        };
      }
      const sessionId = await insertGlobalSession(db, context.userId, context.integrationId);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sessionId }) }] };
    },
  }));

  const bot = createSlackBot(app);
  bot.start();
  return {
    ownerId,
    appId,
    slackApp,
    messages,
    queued,
    sessions,
    toolCalls,
    bot,
    /** The owner's global session, already running in a thread. */
    async globalSessionInThread({ threadTs = '5.5', status, channel_id = 'C1' } = {}) {
      const sessionId = await insertGlobalSession(db, ownerId, appId, status ? { status } : {});
      await insertThread(db, sessionId, { thread_ts: threadTs, channel_id });
      return sessionId;
    },
    /** The owner allowed this Slack user to talk to the global session. */
    allow: (sessionId, slackUserId) =>
      db('slack_session_allowed_users').insert({
        session_id: sessionId,
        slack_user_id: slackUserId,
      }),
    /** The global session finishes a turn, saying `text` (nothing when null). */
    async finishTurn(sessionId, text) {
      if (text != null) await insertAssistantMessage(db, sessionId, text);
      sessions.emit('turn:complete', { session_id: sessionId });
      await new Promise((resolve) => setTimeout(resolve, 30)); // the listener is async
    },
    messageText: (index = 0) => JSON.parse(messages[index].data.message_json).message.content,
    messageJson: (index = 0) => JSON.parse(messages[index].data.message_json),
  };
}

const markdownPosts = () => slack.postMarkdown.mock.calls.map(([, args]) => args);
const nothingSaid = () => {
  expect(slack.postMessage).not.toHaveBeenCalled();
  expect(slack.postMarkdown).not.toHaveBeenCalled();
  expect(slack.postEphemeral).not.toHaveBeenCalled();
};

beforeEach(() => {
  resetSlackUserCache();
  for (const fn of Object.values(slack)) fn.mockReset().mockResolvedValue(undefined);
  slack.postMessage.mockResolvedValue({ channel: 'C1', ts: '30.1' });
  slack.getThreadReplies.mockResolvedValue([]);
  slack.getChannelHistory.mockResolvedValue({ messages: [], hasMore: false, nextCursor: null });
  slack.getChannelInfo.mockResolvedValue({ name: 'dev', isPrivate: false });
  slack.getMessageFiles.mockResolvedValue([]);
  slack.getUserInfo.mockImplementation(async (_token, id) => ({ id, name: PEOPLE[id] }));
  sessionTool.create.mockReset();
});

describe('which events are ignored', () => {
  it.each([
    ['without a user', { user: undefined }],
    ['from a bot', { bot_id: 'B1' }],
    ['from the bot itself', { user: 'UBOT' }],
    ['edits', { type: 'message', subtype: 'message_changed' }],
  ])('%s', async (_name, overrides) => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag(overrides));
    expect(w.toolCalls).toHaveLength(0);
    nothingSaid();
  });

  it('channel chatter that is neither a tag nor in a thread', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, talk({ thread_ts: undefined, text: 'lunch?' }));
    expect(w.toolCalls).toHaveLength(0);
  });

  it('events Slack delivers twice', async () => {
    const w = await world();
    const payload = tag();
    await w.bot.handleEventCallback(w.slackApp, payload);
    await w.bot.handleEventCallback(w.slackApp, payload);
    expect(w.toolCalls).toHaveLength(1);
  });

  it('a tag and a DM event for the same message only once', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag({ channel: 'D1', ts: '5.5' }));
    await w.bot.handleEventCallback(w.slackApp, dm({ ts: '5.5' }));
    expect(w.toolCalls).toHaveLength(1);
  });
});

describe('direct messages', () => {
  it('starts a global session from a 1:1 DM without a mention', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, dm());

    expect(w.toolCalls).toHaveLength(1);
    expect(w.toolCalls[0].args.is_global).toBe(true);
    expect(w.toolCalls[0].args.initial_prompt).toContain('fix the login test');
    expect(w.toolCalls[0].args.initial_prompt).toContain('channel D1, thread_ts 5.5');
  });

  it('keeps talking in the same session for later unthreaded DMs', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread({ channel_id: 'D1' });
    await w.bot.handleEventCallback(w.slackApp, dm({ ts: '9.9', text: 'and add tests' }));

    expect(w.toolCalls).toHaveLength(0);
    expect(w.messages).toHaveLength(1);
    expect(w.messageText()).toContain('and add tests');
    expect(w.messageJson().slack.untagged).toBe(false);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'D1', threadTs: '9.9' });
    expect(
      await db('integration_threads').where({
        session_id: sessionId,
        external_chat_id: 'D1',
        external_thread_id: '9.9',
      })
    ).toHaveLength(1);
  });

  it('starts a separate session for a threaded DM conversation', async () => {
    const w = await world();
    await w.globalSessionInThread({ channel_id: 'D1', threadTs: '5.5' });
    await w.bot.handleEventCallback(
      w.slackApp,
      dm({ ts: '9.1', thread_ts: '9.0', text: 'a new assistant thread' })
    );
    expect(w.toolCalls).toHaveLength(1);
    expect(w.messages).toHaveLength(0);
  });

  it('nudges an unlinked person who DMs the bot to log in', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, dm({ user: 'USTRANGER' }));
    expect(w.toolCalls).toHaveLength(0);
    expect(slack.postEphemeral).toHaveBeenCalledTimes(1);
    expect(slack.postEphemeral.mock.calls[0][1]).toMatchObject({ user: 'USTRANGER' });
  });
});

describe('the first message creates the global session', () => {
  it('starts a global session for the owner with the message as its prompt', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag());

    expect(w.toolCalls).toHaveLength(1);
    const { context, args } = w.toolCalls[0];
    expect(context).toMatchObject({ userId: w.ownerId, integrationId: w.appId });
    expect(context.initialMessageMeta).toMatchObject({ source: 'slack' });
    expect(args.is_global).toBe(true);
    expect(args.initial_prompt).toContain('fix the login test');
    expect(args.initial_prompt).toContain('Slack context');
    expect(args.initial_prompt).toContain('channel C1, thread_ts 5.5');
    expect(w.messages).toHaveLength(0); // the prompt is the first message
  });

  it('records the thread, shows the working status and removes its placeholder', async () => {
    const w = await world();
    slack.postMessage.mockResolvedValueOnce({ channel: 'C1', ts: '7.7' });
    await w.bot.handleEventCallback(w.slackApp, tag());

    const globalSession = await db('sessions').where({ integration_id: w.appId }).first();
    expect(await db('integration_threads').where({ session_id: globalSession.id })).toHaveLength(1);
    expect(slack.setThreadStatus).toHaveBeenCalledWith(
      'xoxb-test',
      expect.objectContaining({ channel: 'C1', threadTs: '5.5' })
    );
    expect(slack.deleteMessage).toHaveBeenCalledWith('xoxb-test', { channel: 'C1', ts: '7.7' });
  });

  it('posts nothing on its own when the turn ends — Slack replies are explicit SlackPostMessage calls', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag());
    const globalSession = await db('sessions').where({ integration_id: w.appId }).first();

    await w.finishTurn(globalSession.id, 'On it — started a session for that.');

    expect(markdownPosts()).toHaveLength(0);
    expect(w.bot.replyTarget(globalSession.id)).toEqual({ channel: 'C1', threadTs: '5.5' });
  });

  it('explains why it could not start (for example no default model) and creates nothing', async () => {
    const w = await world({
      createFails: 'No default builder model. Set one in Settings → Agent.',
    });
    slack.postMessage.mockResolvedValueOnce({ channel: 'C1', ts: '7.7' });
    await w.bot.handleEventCallback(w.slackApp, tag());

    expect(slack.updateMessage).toHaveBeenCalledWith(
      'xoxb-test',
      expect.objectContaining({ ts: '7.7', text: expect.stringContaining('Settings → Agent') })
    );
    expect(await db('sessions').where({ integration_id: w.appId })).toHaveLength(0);
  });

  it('only says hello to an empty tag', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag({ text: '<@UBOT>' }));
    expect(w.toolCalls).toHaveLength(0);
    expect(slack.postMessage.mock.calls[0][1].text).toMatch(/I'm here/);
  });

  it('creates a fresh global session once the old one is archived', async () => {
    const w = await world();
    const old = await w.globalSessionInThread();
    await db('sessions').where({ id: old }).update({ archived_at: new Date().toISOString() });

    await w.bot.handleEventCallback(w.slackApp, tag());
    expect(w.toolCalls).toHaveLength(1);
  });
});

describe('one global session for every thread', () => {
  it('gives a tag in another thread its own global session, owned by the tagger', async () => {
    const w = await world();
    const first = await w.globalSessionInThread({ threadTs: '5.5' });

    await w.bot.handleEventCallback(
      w.slackApp,
      tag({ ts: '8.8', text: '<@UBOT> what is running?' })
    );

    expect(w.toolCalls).toHaveLength(1);
    expect(w.toolCalls[0].context.userId).toBe(w.ownerId);
    expect(w.messages).toHaveLength(0); // the prompt travels with the creation
    const sessions = await db('sessions').where({ integration_id: w.appId });
    expect(sessions).toHaveLength(2);
    const second = sessions.find((session) => session.id !== first);
    expect(
      await db('integration_threads').where({ session_id: second.id }).select('external_thread_id')
    ).toEqual([{ external_thread_id: '8.8' }]);
    expect(await db('integration_threads').where({ session_id: first })).toHaveLength(1);
    expect(w.bot.replyTarget(second.id)).toEqual({ channel: 'C1', threadTs: '8.8' });
  });

  it('passes a tag in the same thread to that thread’s global session and answers there', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread({ threadTs: '5.5' });

    await w.bot.handleEventCallback(
      w.slackApp,
      tag({ ts: '8.8', thread_ts: '5.5', text: '<@UBOT> what is running?' })
    );

    expect(w.toolCalls).toHaveLength(0);
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0].data.session_id).toBe(sessionId);
    expect(w.messageText()).toContain('what is running?');
    expect(w.messageText()).toContain('channel C1, thread_ts 5.5');
    expect(w.messages[0].params.user.id).toBe(w.ownerId);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '5.5' });

    await w.finishTurn(sessionId, 'Two sessions are running.');
    expect(markdownPosts()).toHaveLength(0);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '5.5' });
  });

  it('keeps a thread with the user who started it when someone else tags in it', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread({ threadTs: '5.5' });
    const otherId = await insertUser(db);
    await linkSlackUser(db, w.appId, 'USTRANGER', otherId);

    await w.bot.handleEventCallback(
      w.slackApp,
      tag({ user: 'USTRANGER', ts: '6.1', thread_ts: '5.5' })
    );

    expect(w.toolCalls).toHaveLength(0);
    expect(w.messages).toHaveLength(0);
    expect(await db('sessions').where({ integration_id: w.appId })).toHaveLength(1);
    expect((await db('sessions').where({ id: sessionId }).first()).user_id).toBe(w.ownerId);
  });

  it('labels the message as coming from Slack for the chat', async () => {
    const w = await world();
    await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, tag({ ts: '8.8', thread_ts: '5.5' }));
    expect(w.messageJson()).toMatchObject({
      source: 'slack',
      slack: { user_id: 'UOWNER', user_name: 'Jan', untagged: false, allowed: false },
    });
  });

  it('ignores untagged talk in a served thread', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, talk());
    expect(w.messages).toHaveLength(0);
    expect(w.bot.replyTarget(sessionId)).toBeNull();
  });

  it('delivers a served-thread follow-up only when tagged', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    expect(w.messages).toHaveLength(1);
    expect(w.messageJson().slack.untagged).toBe(false);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '5.5' });
  });

  it('ignores untagged talk in a thread the global session does not serve', async () => {
    const w = await world();
    await w.globalSessionInThread({ threadTs: '1.1' });
    await w.bot.handleEventCallback(w.slackApp, talk());
    expect(w.messages).toHaveLength(0);
  });

  it('ignores saying the bot name without tagging it', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, talk({ text: 'baguette, any news?' }));
    await w.bot.handleEventCallback(
      w.slackApp,
      talk({ thread_ts: undefined, ts: '7.7', text: 'hey baguette' })
    );
    expect(w.toolCalls).toHaveLength(0);
    expect(w.messages).toHaveLength(0);
  });
});

describe('who it listens to', () => {
  it('ignores a stranger in a thread the global session serves — no reply, nothing delivered', async () => {
    const w = await world();
    await w.globalSessionInThread();
    await w.bot.handleEventCallback(
      w.slackApp,
      tag({ user: 'USTRANGER', thread_ts: '5.5', ts: '6.1', text: '<@UBOT> drop the table' })
    );
    await w.bot.handleEventCallback(w.slackApp, talk({ user: 'USTRANGER', text: 'hello?' }));
    expect(w.messages).toHaveLength(0);
    expect(w.toolCalls).toHaveLength(0);
    nothingSaid();
  });

  it('privately nudges someone who is not a Baguette user to log in, and does nothing else', async () => {
    const w = await world();
    await w.bot.handleEventCallback(w.slackApp, tag({ user: 'USTRANGER' }));
    expect(w.toolCalls).toHaveLength(0);
    expect(slack.postEphemeral).toHaveBeenCalledTimes(1);
    expect(slack.postEphemeral.mock.calls[0][1]).toMatchObject({ user: 'USTRANGER' });
    expect(slack.postMessage).not.toHaveBeenCalled();
  });

  it('does not create a global session for an unapproved Baguette user', async () => {
    const w = await world();
    await db('users').where({ id: w.ownerId }).update({ status: 'pending' });
    await w.bot.handleEventCallback(w.slackApp, tag());
    expect(w.toolCalls).toHaveLength(0);
  });

  it('passes on an allowed person’s message as the owner’s global session input, marked as theirs', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.allow(sessionId, 'UFRIEND');

    await w.bot.handleEventCallback(
      w.slackApp,
      addressedTalk({ user: 'UFRIEND', ts: '6.2', text: '<@UBOT> can you check the build?' })
    );

    expect(w.messages).toHaveLength(1);
    expect(w.messages[0].params.user.id).toBe(w.ownerId);
    expect(w.messageText()).toContain('allowed to talk to you');
    expect(w.messageText()).toContain('can you check the build?');
    expect(w.messageJson().slack).toMatchObject({ user_id: 'UFRIEND', allowed: true });
  });

  it('does not let an allowed person start anything in a thread the global session does not serve', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread({ threadTs: '1.1' });
    await w.allow(sessionId, 'UFRIEND');
    await w.bot.handleEventCallback(w.slackApp, tag({ user: 'UFRIEND' }));
    expect(w.messages).toHaveLength(0);
    expect(w.toolCalls).toHaveLength(0);
  });
});

describe('delivery while the global session is busy', () => {
  it('slips the message into a running turn', async () => {
    const w = await world();
    await w.globalSessionInThread({ status: 'running' });
    await db('agents').update({ status: 'running' });
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    expect(w.messages[0].data.force).toBe(true);
    expect(w.messageText()).toContain('middle of a turn');
  });

  it('queues the message while the workspace is still being set up, telling the global session where to answer', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await db('sessions').where({ id: sessionId }).update({ status: 'provisioning' });
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    expect(w.messages).toHaveLength(0);
    expect(w.queued).toHaveLength(1);
    expect(JSON.parse(w.queued[0].data.message_json).message.content).toContain('queued');
    expect(w.bot.replyTarget(sessionId)).toBeNull();
  });

  it('aims replies at the thread of the newest message when two threads talk at once', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread({ threadTs: '5.5' });
    await insertThread(db, sessionId, { thread_ts: '8.8' });
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    await w.bot.handleEventCallback(
      w.slackApp,
      addressedTalk({ thread_ts: '8.8', ts: '8.9', text: '<@UBOT> me too' })
    );
    await w.finishTurn(sessionId, 'Both noted.');
    expect(markdownPosts()).toHaveLength(0);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '8.8' });
  });

  it('reports a failed delivery in the thread', async () => {
    const w = await world();
    await w.globalSessionInThread();
    await db('agents').delete(); // no builder agent
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    expect(slack.postMessage.mock.calls.at(-1)[1].text).toMatch(/isn't available/);
  });
});

describe('answers', () => {
  it('posts nothing for a turn that answers no Slack message (a wake-up)', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.finishTurn(sessionId, 'Session 12 finished.');
    expect(markdownPosts()).toHaveLength(0);
  });

  it('posts nothing for a turn that answers a Slack message — the reply is the agent’s SlackPostMessage call', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());

    await w.finishTurn(sessionId, 'The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');

    expect(markdownPosts()).toHaveLength(0);
    expect(slack.postMessage).not.toHaveBeenCalled();
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '5.5' });
  });

  it('keeps the reply target armed when a turn that said nothing ends (an older turn finishing)', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());

    await w.finishTurn(sessionId, null); // the older turn's completion arrives first
    expect(markdownPosts()).toHaveLength(0);
    expect(w.bot.replyTarget(sessionId)).not.toBeNull();

    await w.finishTurn(sessionId, 'Restarted it.');
    expect(markdownPosts()).toHaveLength(0);
    expect(w.bot.replyTarget(sessionId)).toEqual({ channel: 'C1', threadTs: '5.5' });
  });

  it('retires the reply target once the turn that answered through it ends', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    expect(w.bot.replyTarget(sessionId, 'turn-1')).toEqual({ channel: 'C1', threadTs: '5.5' });

    // A SlackPostMessage that resolved through the target answered the message in that turn.
    w.bot.markReplyTargetAnswered(sessionId, 'turn-1');

    // The answering turn may keep using it (progress, then the answer)...
    expect(w.bot.replyTarget(sessionId, 'turn-1')).toEqual({ channel: 'C1', threadTs: '5.5' });
    // ...but a later wake-up turn must name its thread instead of landing in the old one.
    expect(w.bot.replyTarget(sessionId, 'turn-2')).toBeNull();
    expect(w.bot.replyTarget(sessionId)).toBeNull();
  });

  it('stops aiming at a thread once its message is old, so a later wake-up does not land there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const w = await world();
      const sessionId = await w.globalSessionInThread();
      await w.bot.handleEventCallback(w.slackApp, addressedTalk());
      expect(w.bot.replyTarget(sessionId)).not.toBeNull();

      vi.setSystemTime(Date.now() + 31 * 60 * 1000);
      expect(w.bot.replyTarget(sessionId)).toBeNull();
      await w.finishTurn(sessionId, 'Session 12 finished.');
      expect(markdownPosts()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the working status when the turn ends', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, addressedTalk());
    await w.finishTurn(sessionId, 'Done');
    expect(slack.setThreadStatus).toHaveBeenLastCalledWith(
      'xoxb-test',
      expect.objectContaining({ status: '' })
    );
  });
});

describe('the Stop button', () => {
  const stopped = (overrides = {}) => ({
    event_id: `Ev${(eventCounter += 1)}`,
    event: {
      type: 'agent_session_stopped',
      user: 'UOWNER',
      channel: 'C1',
      thread_ts: '5.5',
      ...overrides,
    },
  });

  it('lets the owner interrupt their global session', async () => {
    const w = await world();
    const sessionId = await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, stopped());
    expect(w.sessions.stop).toHaveBeenCalledWith(sessionId, expect.anything());
  });

  it('tells anyone else privately that only the owner can', async () => {
    const w = await world();
    await w.globalSessionInThread();
    await w.bot.handleEventCallback(w.slackApp, stopped({ user: 'USTRANGER' }));
    expect(w.sessions.stop).not.toHaveBeenCalled();
    expect(slack.postEphemeral.mock.calls[0][1]).toMatchObject({ user: 'USTRANGER' });
  });
});
