/**
 * Scheduled queued messages: kind=scheduled rows dispatched on send_at via messages.create.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession, getPrimaryBuilderAgentId } from '../../test-utils/db.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { useClaudeAgentStub } from '../../test-utils/agent-sdks.js';

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  };
});

const db = createTestDb();

const params = (user) => ({ provider: 'rest', user });
const messageJson = JSON.stringify({
  type: 'user',
  message: { role: 'user', content: 'Later' },
});

async function builderIdentity(extra = {}) {
  const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
  return {
    agent_id: builder.id,
    agent_sdk: 'claude',
    model: 'sonnet',
    ...extra,
  };
}

function makeApp(dbRef) {
  const app = feathers();
  app.set('db', dbRef);
  registerSessionsService(app);
  registerAgentsService(app);
  useClaudeAgentStub(app, { onMessageCreated: vi.fn().mockResolvedValue(undefined) }, [
    'onMessageCreated',
  ]);
  registerQueuedMessagesService(app);
  registerMessagesService(app);
  return app;
}

let app;
let userId;
let sessionId;
beforeEach(async () => {
  vi.clearAllMocks();

  await db('users').insert({ github_id: 101, username: 'alice', status: 'approved' });
  const alice = await db('users').where({ username: 'alice' }).first();
  userId = alice.id;

  await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
  const repo = await db('repos').where({ full_name: 'test/repo' }).first();

  sessionId = await insertTestSession(db, {
    user_id: userId,
    repo_id: repo.id,
    repo_full_name: 'test/repo',
    base_branch: 'main',
    initial_prompt: 'Task',
    short_id: 'aa11bb',
    status: 'active',
  });

  app = makeApp(db);
  await app.setup();
});

describe('queued-messages schedule', () => {
  it('creates a scheduled row via schedule()', async () => {
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const row = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        ...(await builderIdentity()),
      },
      params({ id: userId })
    );
    expect(row.kind).toBe('scheduled');
    expect(row.send_at).toBeTruthy();
    expect(row.message_json).toBe(messageJson);
  });

  it('schedule() keeps a secondary builder agent_id', async () => {
    const [secondaryId] = await db('agents').insert({
      session_id: sessionId,
      ref: 2,
      name: 'Secondary',
      agent_type: 'builder',
      is_primary: 0,
      status: 'stopped',
      agent_sdk: 'claude',
      model: 'sonnet',
      current_turn_id: 0,
    });
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const row = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        agent_id: secondaryId,
        agent_sdk: 'claude',
        model: 'sonnet',
      },
      params({ id: userId })
    );
    expect(row.agent_id).toBe(secondaryId);
  });

  it('stores model snapshot on schedule()', async () => {
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const row = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        ...(await builderIdentity({ model: 'sonnet', model_params: '[{"id":"fast"}]' })),
      },
      params({ id: userId })
    );
    expect(row.model).toBe('sonnet');
    expect(row.model_params).toBe('[{"id":"fast"}]');
  });

  it('schedule() stamps notify_parent_agent_id', async () => {
    const parentSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'Watch',
      short_id: 'glb1',
      status: 'stopped',
    });
    const parentAgentId = await getPrimaryBuilderAgentId(db, parentSessionId);
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const row = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        notify_parent_agent_id: parentAgentId,
        ...(await builderIdentity()),
      },
      { user: { id: userId } }
    );
    expect(row.notify_parent_agent_id).toBe(parentAgentId);
  });

  it('schedule() strips notify_parent_agent_id from REST callers', async () => {
    const parentSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'Watch',
      short_id: 'glb2',
      status: 'stopped',
    });
    const parentAgentId = await getPrimaryBuilderAgentId(db, parentSessionId);
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const row = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        notify_parent_agent_id: parentAgentId,
        ...(await builderIdentity()),
      },
      params({ id: userId })
    );
    expect(row.notify_parent_agent_id).toBeNull();
  });

  it('forbids external create', async () => {
    await expect(
      app
        .service('queued-messages')
        .create({ session_id: sessionId, message_json: messageJson }, params({ id: userId }))
    ).rejects.toThrow(/External access forbidden/);
  });

  it('patch keeps kind=scheduled when another queued row exists', async () => {
    const sendAt = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await app.service('queued-messages').schedule(
      {
        session_id: sessionId,
        message_json: messageJson,
        send_at: sendAt,
        ...(await builderIdentity()),
      },
      params({ id: userId })
    );

    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'Turn queue' },
      }),
      kind: 'turn',
      send_at: null,
      ...(await builderIdentity()),
    });

    const updatedJson = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'Edited later' },
    });
    const patched = await app
      .service('queued-messages')
      .patch(scheduled.id, { message_json: updatedJson }, params({ id: userId }));

    expect(patched.kind).toBe('scheduled');
    expect(patched.send_at).toBeTruthy();
    expect(patched.message_json).toBe(updatedJson);
  });
});

describe('scheduled dispatcher', () => {
  it('sends due messages through messages.create when session is idle', async () => {
    const sendAt = new Date(Date.now() - 1_000).toISOString();
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: messageJson,
      kind: 'scheduled',
      send_at: sendAt,
      ...(await builderIdentity()),
    });

    await app.service('queued-messages').runDue();

    const queued = await db('queued_messages').where({ session_id: sessionId });
    expect(queued).toHaveLength(0);

    const messages = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(messages).toHaveLength(1);
    expect(messages[0].model).toBe('sonnet');
  });

  it('passes the queued model onto the created message', async () => {
    const sendAt = new Date(Date.now() - 1_000).toISOString();
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: messageJson,
      kind: 'scheduled',
      send_at: sendAt,
      ...(await builderIdentity({ model: 'sonnet', model_params: '[{"id":"fast"}]' })),
    });

    await app.service('queued-messages').runDue();

    const messages = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(messages).toHaveLength(1);
    expect(messages[0].model).toBe('sonnet');
    expect(messages[0].model_params).toBe('[{"id":"fast"}]');
  });

  it('queues into turn queue when session is running at dispatch time', async () => {
    await db('agents')
      .where({ session_id: sessionId, is_primary: 1 })
      .update({ status: 'running' });
    const sendAt = new Date(Date.now() - 1_000).toISOString();
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: messageJson,
      kind: 'scheduled',
      send_at: sendAt,
      ...(await builderIdentity()),
    });

    await app.service('queued-messages').runDue();

    const turnQueue = await db('queued_messages').where({ session_id: sessionId, kind: 'turn' });
    expect(turnQueue).toHaveLength(1);
    expect(JSON.parse(turnQueue[0].message_json)).toEqual({
      type: 'user',
      content: 'Later',
    });

    const messages = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(messages).toHaveLength(0);
  });

  it('runDue copies notify_parent_agent_id onto the sent message', async () => {
    const parentSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'Watch',
      short_id: 'glb3',
      status: 'stopped',
    });
    const parentAgentId = await getPrimaryBuilderAgentId(db, parentSessionId);
    const sendAt = new Date(Date.now() - 1_000).toISOString();
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: messageJson,
      kind: 'scheduled',
      send_at: sendAt,
      notify_parent_agent_id: parentAgentId,
      ...(await builderIdentity()),
    });

    await app.service('queued-messages').runDue();

    const messages = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(messages).toHaveLength(1);
    expect(messages[0].notify_parent_agent_id).toBe(parentAgentId);
  });

  it('runDue copies notify_parent_agent_id onto a turn-queue row when busy', async () => {
    await db('agents')
      .where({ session_id: sessionId, is_primary: 1 })
      .update({ status: 'running' });
    const parentSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'Watch',
      short_id: 'glb4',
      status: 'stopped',
    });
    const parentAgentId = await getPrimaryBuilderAgentId(db, parentSessionId);
    const [scheduledId] = await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      message_json: messageJson,
      kind: 'scheduled',
      send_at: new Date(Date.now() - 1_000).toISOString(),
      notify_parent_agent_id: parentAgentId,
      ...(await builderIdentity()),
    });

    await app.service('queued-messages').runDue();

    const turnQueue = await db('queued_messages').where({ session_id: sessionId, kind: 'turn' });
    expect(turnQueue).toHaveLength(1);
    expect(turnQueue[0].notify_parent_agent_id).toBe(parentAgentId);
    expect(turnQueue[0].origin_queued_message_id).toBe(scheduledId);
  });
});
