/**
 * Slack global sessions: thread lookup/creation, channel serving, allowed users, and repo scope.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';

const sessionTool = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../mcp/tools/create-session.js', () => ({ createCreateSessionTool: sessionTool.create }));

import { encrypt } from '../../lib/encrypt.js';
import { resolveAllowedRepoIdsForSession } from '../mcp/lib/integration-repo-access.js';
import { sessionRepoScope } from '../slack/slack-repo-scope.js';
import {
  allowedSlackIds,
  ensureSlackThreadSession,
  findLiveChannelSessions,
  findLiveThreadSessions,
  isSlackUserAllowed,
  servesSlackChannel,
  setAllowedSlackIds,
  slackIdOf,
} from '../slack/slack-sessions.js';
import {
  decryptedApp,
  insertGlobalSession,
  insertSlackApp,
  insertThread,
  insertUser,
  linkSlackUser,
  slackTestApp,
} from './slack-test-helpers.js';

const db = createTestDb();

const sessionPatch = vi.fn(async (id, data) => {
  await db('sessions').where({ id }).update(data);
  return db('sessions').where({ id }).first();
});

async function setThreadSession(integrationId, channelId, threadTs, sessionId) {
  const now = new Date().toISOString();
  await db('integration_threads')
    .insert({
      integration_id: integrationId,
      session_id: sessionId,
      external_chat_id: channelId,
      external_thread_id: threadTs,
      created_at: now,
      updated_at: now,
    })
    .onConflict(['integration_id', 'external_chat_id', 'external_thread_id'])
    .merge({ session_id: sessionId, updated_at: now });
}

const testApp = () =>
  slackTestApp(db, {
    sessions: { patch: sessionPatch },
    integrations: {
      async find() {
        return [];
      },
      setThreadSession,
    },
  });

async function setup() {
  const userId = await insertUser(db);
  const appId = await insertSlackApp(db);
  return { userId, appId, user: { id: userId }, slackApp: decryptedApp({ id: appId }) };
}

/** A CreateSession stand-in that creates the global session row, or fails with `error`. */
function stubCreateSession({ error = null } = {}) {
  const calls = [];
  sessionTool.create.mockImplementation((context) => ({
    handler: async (args) => {
      calls.push({ context, args });
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (error) return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error }) }] };
      const sessionId = await insertGlobalSession(db, context.userId, context.integrationId);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sessionId }) }] };
    },
  }));
  return calls;
}

beforeEach(() => {
  sessionTool.create.mockReset();
  sessionPatch.mockClear();
});

const THREAD = { channelId: 'C1', threadTs: '9.9' };

describe('findLiveThreadSessions', () => {
  it('finds the live global session serving a thread in an app, and nothing else', async () => {
    const { userId, appId } = await setup();
    expect(await findLiveThreadSessions(db, appId, 'C1', '9.9')).toEqual([]);

    const sessionId = await insertGlobalSession(db, userId, appId);
    await insertThread(db, sessionId);
    expect((await findLiveThreadSessions(db, appId, 'C1', '9.9')).map((s) => s.id)).toEqual([
      sessionId,
    ]);
    expect(await findLiveThreadSessions(db, appId + 1, 'C1', '9.9')).toEqual([]);
    expect(await findLiveThreadSessions(db, appId, 'C1', '1.1')).toEqual([]);
    expect(await findLiveThreadSessions(db, appId, 'C2', '9.9')).toEqual([]);
  });

  it('stops serving a thread once the global session is archived', async () => {
    const { userId, appId } = await setup();
    const sessionId = await insertGlobalSession(db, userId, appId);
    await insertThread(db, sessionId);
    await db('sessions').where({ id: sessionId }).update({ archived_at: new Date().toISOString() });
    expect(await findLiveThreadSessions(db, appId, 'C1', '9.9')).toEqual([]);
  });

  it('knows which channels a global session serves', async () => {
    const { userId, appId } = await setup();
    const sessionId = await insertGlobalSession(db, userId, appId);
    await insertThread(db, sessionId);
    expect(await servesSlackChannel(db, sessionId, 'C1')).toBe(true);
    expect(await servesSlackChannel(db, sessionId, 'C2')).toBe(false);
  });
});

describe('findLiveChannelSessions', () => {
  it('returns each live session in a channel once, newest first', async () => {
    const { userId, appId } = await setup();
    const older = await insertGlobalSession(db, userId, appId);
    const newer = await insertGlobalSession(db, userId, appId);
    await db('sessions').where({ id: older }).update({ updated_at: '2026-01-01T00:00:00.000Z' });
    await db('sessions').where({ id: newer }).update({ updated_at: '2026-06-01T00:00:00.000Z' });
    await insertThread(db, older, { channel_id: 'D1', thread_ts: '1.1' });
    await insertThread(db, older, { channel_id: 'D1', thread_ts: '1.2' });
    await insertThread(db, newer, { channel_id: 'D1', thread_ts: '2.2' });

    expect((await findLiveChannelSessions(db, appId, 'D1')).map((s) => s.id)).toEqual([
      newer,
      older,
    ]);
    expect(await findLiveChannelSessions(db, appId, 'C1')).toEqual([]);
  });
});

describe('ensureSlackThreadSession', () => {
  it('creates the thread’s global session through CreateSession, owned by the user and typed with the app', async () => {
    const { user, userId, slackApp, appId } = await setup();
    const calls = stubCreateSession();
    const meta = { source: 'slack' };

    const { session, created } = await ensureSlackThreadSession(testApp(), {
      slackApp,
      user,
      ...THREAD,
      prompt: 'first message',
      messageMeta: meta,
    });

    expect(created).toBe(true);
    expect(session.integration_id).toBe(appId);
    expect(session.user_id).toBe(userId);
    expect(sessionPatch).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ integration_id: appId }),
      { provider: undefined }
    );
    expect(JSON.parse(session.integration_context_json)).toMatchObject({
      type: 'slack',
      channel_id: 'C1',
      thread_ts: '9.9',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual({ is_global: true, initial_prompt: 'first message' });
    expect(calls[0].context.resolveBuilderModel).toBeTypeOf('function');
    expect(calls[0].context).toMatchObject({
      integrationId: appId,
      initialMessageMeta: meta,
      integrationContext: {
        type: 'slack',
        channel_id: 'C1',
        thread_ts: '9.9',
        chat_id: 'C1',
        message_thread_id: '9.9',
      },
    });
    // It serves its thread from the start.
    const serving = await findLiveThreadSessions(db, appId, 'C1', '9.9');
    expect(serving.map((s) => s.id)).toEqual([session.id]);
  });

  it('returns the thread’s existing global session without creating another', async () => {
    const { user, slackApp, userId, appId } = await setup();
    const existing = await insertGlobalSession(db, userId, appId);
    await insertThread(db, existing);
    const calls = stubCreateSession();
    const { session, created } = await ensureSlackThreadSession(testApp(), {
      slackApp,
      user,
      ...THREAD,
      prompt: 'x',
    });
    expect(created).toBe(false);
    expect(session.id).toBe(existing);
    expect(calls).toHaveLength(0);
  });

  it('reuses the channel’s live session and binds the new thread when asked', async () => {
    const { user, slackApp, userId, appId } = await setup();
    const existing = await insertGlobalSession(db, userId, appId);
    await insertThread(db, existing, { channel_id: 'D1', thread_ts: '1.1' });
    const calls = stubCreateSession();
    const { session, created } = await ensureSlackThreadSession(testApp(), {
      slackApp,
      user,
      channelId: 'D1',
      threadTs: '2.2',
      prompt: 'later',
      reuseChannel: true,
    });
    expect(created).toBe(false);
    expect(session.id).toBe(existing);
    expect(calls).toHaveLength(0);
    expect((await findLiveThreadSessions(db, appId, 'D1', '2.2')).map((s) => s.id)).toEqual([
      existing,
    ]);
  });

  it('gives another thread of the same user its own global session', async () => {
    const { user, slackApp, userId, appId } = await setup();
    const first = await insertGlobalSession(db, userId, appId);
    await insertThread(db, first);
    const calls = stubCreateSession();
    const { session, created } = await ensureSlackThreadSession(testApp(), {
      slackApp,
      user,
      channelId: 'C1',
      threadTs: '1.1',
      prompt: 'x',
    });
    expect(created).toBe(true);
    expect(session.id).not.toBe(first);
    expect(calls).toHaveLength(1);
  });

  it('creates only one global session when two first messages of a thread race', async () => {
    const { user, slackApp } = await setup();
    const calls = stubCreateSession();
    const app = testApp();
    const [a, b] = await Promise.all([
      ensureSlackThreadSession(app, { slackApp, user, ...THREAD, prompt: 'one' }),
      ensureSlackThreadSession(app, { slackApp, user, ...THREAD, prompt: 'two' }),
    ]);
    expect(calls).toHaveLength(1);
    expect(a.session.id).toBe(b.session.id);
  });

  it('fails with the tool’s message (for example no default model in Settings)', async () => {
    const { user, slackApp } = await setup();
    stubCreateSession({ error: 'No default builder model. Set one in Settings → Agent.' });
    await expect(
      ensureSlackThreadSession(testApp(), { slackApp, user, ...THREAD, prompt: 'x' })
    ).rejects.toThrow('Settings → Agent');
    // …and a later message can try again.
    stubCreateSession();
    expect(
      (await ensureSlackThreadSession(testApp(), { slackApp, user, ...THREAD, prompt: 'x' }))
        .created
    ).toBe(true);
  });
});

describe('allowed people', () => {
  it('starts with nobody and replaces the list as a whole', async () => {
    const { userId, appId } = await setup();
    const sessionId = await insertGlobalSession(db, userId, appId);
    expect(await allowedSlackIds(db, sessionId)).toEqual([]);

    await setAllowedSlackIds(db, sessionId, ['U2', 'U3', 'U2']);
    expect((await allowedSlackIds(db, sessionId)).sort()).toEqual(['U2', 'U3']);
    expect(await isSlackUserAllowed(db, sessionId, 'U2')).toBe(true);

    await setAllowedSlackIds(db, sessionId, ['U3']);
    expect(await allowedSlackIds(db, sessionId)).toEqual(['U3']);
    expect(await isSlackUserAllowed(db, sessionId, 'U2')).toBe(false);

    await setAllowedSlackIds(db, sessionId, []);
    expect(await allowedSlackIds(db, sessionId)).toEqual([]);
  });

  it('keeps each global session’s list apart', async () => {
    const { userId, appId } = await setup();
    const other = await insertUser(db);
    const mine = await insertGlobalSession(db, userId, appId);
    const theirs = await insertGlobalSession(db, other, appId);
    await setAllowedSlackIds(db, mine, ['U2']);
    expect(await isSlackUserAllowed(db, theirs, 'U2')).toBe(false);
  });

  it('replaces the allow-list through the slack service when given an app', async () => {
    const { userId, appId } = await setup();
    const sessionId = await insertGlobalSession(db, userId, appId);
    const app = testApp();
    const spy = vi.spyOn(app.service('admin/slack'), 'replaceSessionAllowedUsers');
    await setAllowedSlackIds(app, sessionId, ['U9', 'U9']);
    expect(spy).toHaveBeenCalledWith(sessionId, ['U9', 'U9']);
    expect(await allowedSlackIds(db, sessionId)).toEqual(['U9']);
  });
});

describe('owner and repository scope', () => {
  it('finds the Slack id a Baguette user linked', async () => {
    const { userId, appId } = await setup();
    expect(await slackIdOf(db, appId, userId)).toBeNull();
    await linkSlackUser(db, appId, 'UOWNER', userId);
    expect(await slackIdOf(db, appId, userId)).toBe('UOWNER');
  });

  it('limits repositories only when the app lists some', async () => {
    const { appId } = await setup();
    const app = testApp();
    expect(await sessionRepoScope(app, { integration_id: appId })).toBeNull();

    await db('integrations')
      .where({ id: appId })
      .update({ config_json: JSON.stringify({ allowed_repo_ids: [3, 5] }) });
    expect(await sessionRepoScope(app, { integration_id: appId })).toEqual([3, 5]);

    await db('integrations')
      .where({ id: appId })
      .update({ config_json: JSON.stringify({ allowed_repo_ids: [] }) });
    expect(await sessionRepoScope(app, { integration_id: appId })).toBeNull();
    expect(
      await resolveAllowedRepoIdsForSession(db, { integration_id: appId, is_global: 1 })
    ).toBeNull();
    await db('integrations').where({ id: appId }).update({ config_json: 'garbage' });
    expect(await sessionRepoScope(app, { integration_id: appId })).toBeNull();
  });

  it('is not influenced by other apps', async () => {
    const { appId } = await setup();
    const other = await insertSlackApp(db, { bot_token_encrypted: encrypt('x') });
    await db('integrations')
      .where({ id: other })
      .update({ config_json: JSON.stringify({ allowed_repo_ids: [1] }) });
    expect(await sessionRepoScope(testApp(), { integration_id: appId })).toBeNull();
  });
});
