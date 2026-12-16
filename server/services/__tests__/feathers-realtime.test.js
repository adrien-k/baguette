/**
 * Feathers v6 SSE channels and realtime publishers (registerFeathersRealtime).
 */
import { createServer } from 'http';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createHandler, errorHandler, queryParser, bodyParser } from 'feathers/http';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { toAbortableNodeHandler } from '../../lib/feathers-node-handler.js';

const dbMock = vi.hoisted(() => ({ current: null }));
vi.mock('../../db.js', () => ({ default: (table) => dbMock.current(table) }));

import { registerFeathersRealtime, SESSION_USER_EVENTS } from '../feathers/realtime.js';

function makeCrudService(customEvents = []) {
  return {
    events: customEvents,
    async create(data) {
      return data;
    },
    async patch(id, data) {
      return { id, ...data };
    },
    async update(id, data) {
      return { id, ...data };
    },
    async remove(id) {
      return { id };
    },
  };
}

function registerStubServices(app) {
  app.use('sessions', makeCrudService(SESSION_USER_EVENTS));
  app.use('messages', makeCrudService());
  app.use('agents', makeCrudService());
  app.use('tasks', makeCrudService(['log']));
  app.use('repos', makeCrudService());
  app.use('queued-messages', makeCrudService());
  app.use('loops', makeCrudService());
  app.use('session-issues', makeCrudService());
  app.use('session-todos', makeCrudService());
  app.use('session-plans', makeCrudService());
  app.use('session-images', makeCrudService());
  app.use('session-files', makeCrudService());
  app.use('users', makeCrudService(['github:bad-credentials']));
  app.use('mcp-clients', makeCrudService());
}

function makeRealtimeApp() {
  const app = feathers();
  registerStubServices(app);
  registerFeathersRealtime(app);
  return app;
}

function joinUserOnConnect(app, userId) {
  const connection = { user: { id: userId } };
  app.emit('connection', connection);
  return connection;
}

function waitForPublish(app) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('publish timeout')), 5000);
    app.once('publish', (event, channel, hook) => {
      clearTimeout(timer);
      resolve({ event, channel, hook });
    });
  });
}

function payloadForConnection(channel, connection, hook) {
  if (channel.dataFor) {
    const mapped = channel.dataFor(connection);
    if (mapped !== undefined) return mapped;
  }
  return hook.result;
}

const db = createTestDb();

describe('registerFeathersRealtime', () => {
  beforeEach(() => {
    dbMock.current = db;
  });

  it('joins authenticated and user/{id} when connection has a user', () => {
    const app = makeRealtimeApp();
    const connection = joinUserOnConnect(app, 42);

    expect(app.channel('authenticated').connections).toContain(connection);
    expect(app.channel('user/42').connections).toContain(connection);
  });

  it('does not join channels for anonymous connections', () => {
    const app = makeRealtimeApp();
    app.emit('connection', {});

    expect(app.channel('authenticated').connections).toHaveLength(0);
    expect(app.channel('user/1').connections).toHaveLength(0);
  });

  it('strips short_id from session CRUD publish payloads', async () => {
    const app = makeRealtimeApp();
    joinUserOnConnect(app, 1);

    const publishPromise = waitForPublish(app);
    await app.service('sessions').create({
      id: 10,
      user_id: 1,
      short_id: 'abc123',
      label: 'Test',
    });
    const { event, channel, hook } = await publishPromise;

    expect(event).toBe('created');
    const payload = payloadForConnection(channel, app.channel('user/1').connections[0], hook);
    expect(payload).toMatchObject({ id: 10, user_id: 1, label: 'Test' });
    expect(payload).not.toHaveProperty('short_id');
  });

  it('publishes mcp-clients CRUD to the owner and strips tokens', async () => {
    const app = makeRealtimeApp();
    const owner = joinUserOnConnect(app, 1);
    const other = joinUserOnConnect(app, 2);

    const publishPromise = waitForPublish(app);
    await app.service('mcp-clients').create({
      id: 9,
      user_id: 1,
      label: 'Cursor',
      token: 'bgmcp_plaintext_should_not_broadcast_xxxx',
      token_encrypted: 'enc',
      message: 'Copy this token now',
      read_only: false,
    });
    const { event, channel, hook } = await publishPromise;

    expect(event).toBe('created');
    expect(channel.connections).toContain(owner);
    expect(channel.connections).not.toContain(other);
    const payload = payloadForConnection(channel, owner, hook);
    expect(payload).toMatchObject({ id: 9, user_id: 1, label: 'Cursor', read_only: false });
    expect(payload).not.toHaveProperty('token');
    expect(payload).not.toHaveProperty('token_encrypted');
    expect(payload).not.toHaveProperty('message');
  });

  it('publishes a minimal payload when a session is unshared', async () => {
    const app = makeRealtimeApp();
    const ownerConn = joinUserOnConnect(app, 1);
    const otherConn = joinUserOnConnect(app, 2);

    const publishPromise = waitForPublish(app);
    await app.service('sessions').patch(10, {
      user_id: 1,
      is_shared: 0,
      _was_shared: true,
      label: 'secret',
      initial_prompt: 'do not leak this prompt',
    });
    const { event, channel, hook } = await publishPromise;

    expect(event).toBe('patched');
    expect(channel.connections).toContain(ownerConn);
    expect(channel.connections).toContain(otherConn);
    const payload = payloadForConnection(channel, otherConn, hook);
    expect(payload).toEqual({ id: 10, user_id: 1, is_shared: 0 });
  });

  it('publishes a minimal payload when a loop is unshared', async () => {
    const app = makeRealtimeApp();
    const otherConn = joinUserOnConnect(app, 2);

    const publishPromise = waitForPublish(app);
    await app.service('loops').patch(4, {
      user_id: 1,
      is_shared: 0,
      _was_shared: true,
      prompt: 'secret loop prompt',
      schedule: '0 * * * *',
    });
    const { event, channel, hook } = await publishPromise;

    expect(event).toBe('patched');
    expect(channel.connections).toContain(otherConn);
    const payload = payloadForConnection(channel, otherConn, hook);
    expect(payload).toEqual({ id: 4, user_id: 1, is_shared: 0 });
  });

  it('strips last_viewed_at from session CRUD publish payloads', async () => {
    const app = makeRealtimeApp();
    joinUserOnConnect(app, 1);

    const publishPromise = waitForPublish(app);
    await app.service('sessions').patch(10, {
      user_id: 1,
      status: 'stopped',
      last_viewed_at: '2026-01-01T00:00:00.000Z',
    });
    const { event, channel, hook } = await publishPromise;

    expect(event).toBe('patched');
    const payload = payloadForConnection(channel, app.channel('user/1').connections[0], hook);
    expect(payload).toMatchObject({ id: 10, user_id: 1, status: 'stopped' });
    expect(payload).not.toHaveProperty('last_viewed_at');
  });

  it('does not deliver another user’s session events to the wrong connection', async () => {
    await db('users').insert([
      { github_id: 1, username: 'alice', status: 'approved' },
      { github_id: 2, username: 'bob', status: 'approved' },
    ]);
    const alice = await db('users').where({ username: 'alice' }).first();
    const bob = await db('users').where({ username: 'bob' }).first();

    await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
    const repo = await db('repos').where({ full_name: 'test/repo' }).first();
    const sessionId = await insertTestSession(db, {
      user_id: alice.id,
      repo_id: repo.id,
      repo_full_name: repo.full_name,
      base_branch: 'main',
      initial_prompt: 'Task',
    });

    const app = makeRealtimeApp();
    const aliceConn = joinUserOnConnect(app, alice.id);
    const bobConn = joinUserOnConnect(app, bob.id);

    const publishPromise = waitForPublish(app);
    await app.service('messages').create({
      id: 1,
      session_id: sessionId,
      content: 'hello',
    });
    const { channel } = await publishPromise;

    expect(channel.connections).toContain(aliceConn);
    expect(channel.connections).not.toContain(bobConn);
  });

  it('delivers shared session events to other authenticated connections', async () => {
    await db('users').insert([
      { github_id: 11, username: 'alice-share', status: 'approved' },
      { github_id: 12, username: 'bob-share', status: 'approved' },
    ]);
    const alice = await db('users').where({ username: 'alice-share' }).first();
    const bob = await db('users').where({ username: 'bob-share' }).first();
    await db('repos').insert({ full_name: 'test/shared-repo', repo_path: '/tmp/shared-repo' });
    const repo = await db('repos').where({ full_name: 'test/shared-repo' }).first();
    const sessionId = await insertTestSession(db, {
      user_id: alice.id,
      repo_id: repo.id,
      repo_full_name: repo.full_name,
      base_branch: 'main',
      initial_prompt: 'Shared',
      is_shared: 1,
    });

    const app = makeRealtimeApp();
    const aliceConn = joinUserOnConnect(app, alice.id);
    const bobConn = joinUserOnConnect(app, bob.id);

    const publishPromise = waitForPublish(app);
    await app.service('messages').create({
      id: 2,
      session_id: sessionId,
      content: 'hello shared',
    });
    const { channel } = await publishPromise;

    expect(channel.connections).toContain(aliceConn);
    expect(channel.connections).toContain(bobConn);
  });

  it('delivers turn:complete for a shared session to other authenticated connections', async () => {
    await db('users').insert([
      { github_id: 21, username: 'alice-turn', status: 'approved' },
      { github_id: 22, username: 'bob-turn', status: 'approved' },
    ]);
    const alice = await db('users').where({ username: 'alice-turn' }).first();
    const bob = await db('users').where({ username: 'bob-turn' }).first();
    await db('repos').insert({ full_name: 'test/turn-repo', repo_path: '/tmp/turn-repo' });
    const repo = await db('repos').where({ full_name: 'test/turn-repo' }).first();
    const sessionId = await insertTestSession(db, {
      user_id: alice.id,
      repo_id: repo.id,
      repo_full_name: repo.full_name,
      base_branch: 'main',
      initial_prompt: 'Shared turn',
      is_shared: 1,
    });

    const app = makeRealtimeApp();
    const aliceConn = joinUserOnConnect(app, alice.id);
    const bobConn = joinUserOnConnect(app, bob.id);

    const publishPromise = waitForPublish(app);
    app.service('sessions').emit('turn:complete', {
      session_id: sessionId,
      user_id: alice.id,
    });
    const { event, channel } = await publishPromise;

    expect(event).toBe('turn:complete');
    expect(channel.connections).toContain(aliceConn);
    expect(channel.connections).toContain(bobConn);
  });

  it('does not deliver turn:complete for a private session to other users', async () => {
    await db('users').insert([
      { github_id: 31, username: 'alice-priv', status: 'approved' },
      { github_id: 32, username: 'bob-priv', status: 'approved' },
    ]);
    const alice = await db('users').where({ username: 'alice-priv' }).first();
    const bob = await db('users').where({ username: 'bob-priv' }).first();
    await db('repos').insert({ full_name: 'test/priv-repo', repo_path: '/tmp/priv-repo' });
    const repo = await db('repos').where({ full_name: 'test/priv-repo' }).first();
    const sessionId = await insertTestSession(db, {
      user_id: alice.id,
      repo_id: repo.id,
      repo_full_name: repo.full_name,
      base_branch: 'main',
      initial_prompt: 'Private turn',
    });

    const app = makeRealtimeApp();
    const aliceConn = joinUserOnConnect(app, alice.id);
    const bobConn = joinUserOnConnect(app, bob.id);

    const publishPromise = waitForPublish(app);
    app.service('sessions').emit('turn:complete', {
      session_id: sessionId,
      user_id: alice.id,
    });
    const { channel } = await publishPromise;

    expect(channel.connections).toContain(aliceConn);
    expect(channel.connections).not.toContain(bobConn);
  });

  it('leaves all channels on disconnect', () => {
    const app = makeRealtimeApp();
    const connection = joinUserOnConnect(app, 7);

    app.emit('disconnect', connection);

    expect(app.channel('authenticated').connections).not.toContain(connection);
    expect(app.channel('user/7').connections).not.toContain(connection);
  });

  it('broadcasts repos CRUD to all authenticated connections', async () => {
    const app = makeRealtimeApp();
    const conn1 = joinUserOnConnect(app, 1);
    const conn2 = joinUserOnConnect(app, 2);

    const publishPromise = waitForPublish(app);
    await app.service('repos').create({ id: 99, full_name: 'org/repo' });
    const { event, channel } = await publishPromise;

    expect(event).toBe('created');
    expect(channel.connections).toContain(conn1);
    expect(channel.connections).toContain(conn2);
  });
});

describe('AbortableSseService over HTTP', () => {
  let server;
  let app;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
    if (app) {
      await app.teardown();
      app = null;
    }
  });

  it('drops channel membership and emits disconnect when the client aborts', async () => {
    app = makeRealtimeApp();
    await app.setup();

    const handler = createHandler(app, [errorHandler(), queryParser(), bodyParser()]);
    server = createServer(
      toAbortableNodeHandler(handler, () => ({ user: { id: 1, status: 'approved' } }))
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const disconnected = new Promise((resolve) => {
      app.once('disconnect', resolve);
    });

    const abortController = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/sse`, {
      signal: abortController.signal,
    });
    expect(response.ok).toBe(true);
    const bodyReader = response.body.getReader();
    await bodyReader.read();
    expect(app.channel('user/1').connections.length).toBeGreaterThan(0);

    abortController.abort();
    await disconnected;

    expect(app.channel('authenticated').connections).toHaveLength(0);
    expect(app.channel('user/1').connections).toHaveLength(0);
  }, 10000);

  it('writes SSE heartbeat comments on an idle stream', async () => {
    app = makeRealtimeApp();
    await app.setup();

    const handler = createHandler(app, [errorHandler(), queryParser(), bodyParser()]);
    server = createServer(
      toAbortableNodeHandler(handler, () => ({ user: { id: 1, status: 'approved' } }), {
        heartbeatMs: 40,
      })
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const abortController = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/sse`, {
      signal: abortController.signal,
    });
    expect(response.ok).toBe(true);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const bodyReader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 2000;
    while (!text.includes(': heartbeat') && Date.now() < deadline) {
      const { value, done } = await bodyReader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    abortController.abort();

    expect(text).toContain(': heartbeat');
  }, 10000);

  it('caches session visibility across high-frequency events and updates on share/unshare/remove', async () => {
    app = makeRealtimeApp();
    await db('users').insert({ github_id: 9001, username: 'owner', status: 'approved' });
    const owner = await db('users').where({ username: 'owner' }).first();
    const ownerConn = joinUserOnConnect(app, owner.id);
    const otherConn = joinUserOnConnect(app, owner.id + 1);

    const sessId = await insertTestSession(db, {
      user_id: owner.id,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'test prompt',
      is_shared: 0,
      short_id: 'rtcache1',
    });

    let selectCount = 0;
    const prevDb = dbMock.current;
    dbMock.current = (table) => {
      if (table === 'sessions') selectCount += 1;
      return prevDb(table);
    };
    try {
      // First tasks.log queries SQLite and caches private session (owner only).
      let pub = waitForPublish(app);
      app.service('tasks').emit('log', { session_id: sessId, line: 'chunk 1' });
      let res = await pub;
      expect(selectCount).toBe(1);
      expect(res.channel.connections).toContain(ownerConn);
      expect(res.channel.connections).not.toContain(otherConn);

      // Second tasks.log hits cache — zero additional SQLite queries.
      pub = waitForPublish(app);
      app.service('tasks').emit('log', { session_id: sessId, line: 'chunk 2' });
      await pub;
      expect(selectCount).toBe(1);

      // Share session via sessions.patch -> cache updates immediately, no DB query on next log.
      await app.service('sessions').patch(sessId, { user_id: owner.id, is_shared: 1 });
      pub = waitForPublish(app);
      app.service('tasks').emit('log', { session_id: sessId, line: 'chunk 3' });
      res = await pub;
      expect(selectCount).toBe(1);
      expect(res.channel.connections).toContain(ownerConn);
      expect(res.channel.connections).toContain(otherConn);

      // Unshare session -> cache updates immediately to private.
      await app
        .service('sessions')
        .patch(sessId, { user_id: owner.id, is_shared: 0, _was_shared: true });
      pub = waitForPublish(app);
      app.service('tasks').emit('log', { session_id: sessId, line: 'chunk 4' });
      res = await pub;
      expect(selectCount).toBe(1);
      expect(res.channel.connections).toContain(ownerConn);
      expect(res.channel.connections).not.toContain(otherConn);

      // Remove session -> evicts cache, so subsequent lookup hits DB again.
      await app.service('sessions').remove(sessId);
      pub = waitForPublish(app);
      app.service('tasks').emit('log', { session_id: sessId, line: 'chunk 5' });
      await pub;
      expect(selectCount).toBe(2);
    } finally {
      dbMock.current = prevDb;
    }
  });
});
