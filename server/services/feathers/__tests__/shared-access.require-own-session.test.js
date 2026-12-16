import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb, insertTestSession } from '../../../test-utils/db.js';
import { createRequireOwnSessionForWrite, requireOwnSessionForWrite } from '../shared-access.js';

const db = createTestDb();

function feathersApp() {
  return { get: (key) => (key === 'db' ? db : undefined) };
}

describe('requireOwnSessionForWrite', () => {
  let ownerId;
  let otherId;
  let sessionId;
  let agentId;

  beforeEach(async () => {
    await db('users').insert([
      { github_id: 11, username: 'owner', status: 'approved' },
      { github_id: 12, username: 'other', status: 'approved' },
    ]);
    ownerId = (await db('users').where({ username: 'owner' }).first()).id;
    otherId = (await db('users').where({ username: 'other' }).first()).id;
    await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
    const repo = await db('repos').where({ full_name: 'test/repo' }).first();
    sessionId = await insertTestSession(db, {
      user_id: ownerId,
      repo_id: repo.id,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'Task',
      short_id: 'own01a',
      status: 'stopped',
    });
    agentId = (await db('agents').where({ session_id: sessionId, is_primary: 1 }).first()).id;
  });

  it('returns internal calls and unauthenticated external calls unchanged', async () => {
    const internal = {
      app: feathersApp(),
      id: agentId,
      params: { user: { id: otherId } },
      service: { options: { name: 'agents' } },
    };
    expect(await requireOwnSessionForWrite(internal)).toBe(internal);

    const anon = {
      app: feathersApp(),
      id: agentId,
      params: { provider: 'rest' },
      service: { options: { name: 'agents' } },
    };
    expect(await requireOwnSessionForWrite(anon)).toBe(anon);
  });

  it('loads session_id from the row when an id is present, ignoring a spoofed payload', async () => {
    const repo = await db('repos').where({ full_name: 'test/repo' }).first();
    const otherSessionId = await insertTestSession(db, {
      user_id: otherId,
      repo_id: repo.id,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'Other',
      short_id: 'own01b',
      status: 'stopped',
    });
    const ctx = {
      app: feathersApp(),
      id: agentId,
      data: { session_id: otherSessionId },
      params: { provider: 'rest', user: { id: ownerId } },
      service: { options: { name: 'agents' } },
    };
    expect(await requireOwnSessionForWrite(ctx)).toBe(ctx);

    const stolen = {
      ...ctx,
      params: { provider: 'rest', user: { id: otherId } },
    };
    const err = await requireOwnSessionForWrite(stolen).then(
      () => null,
      (error) => error
    );
    expect(err).toBeNotFoundError();
    expect(err.message).toBe('Session not found');
  });

  it('uses data.session_id when there is no row id, and getTask for in-memory services', async () => {
    const created = {
      app: feathersApp(),
      data: { session_id: sessionId },
      params: { provider: 'rest', user: { id: ownerId } },
      service: { options: { name: 'messages' } },
    };
    expect(await requireOwnSessionForWrite(created)).toBe(created);

    const missing = { ...created, data: {} };
    const missingErr = await requireOwnSessionForWrite(missing).then(
      () => null,
      (error) => error
    );
    expect(missingErr).toBeNotFoundError();

    const task = {
      app: feathersApp(),
      id: 7,
      params: { provider: 'rest', user: { id: ownerId } },
      service: { getTask: () => ({ session_id: sessionId }) },
    };
    expect(await requireOwnSessionForWrite(task)).toBe(task);

    const foreignTask = {
      ...task,
      params: { provider: 'rest', user: { id: otherId } },
    };
    const foreignErr = await requireOwnSessionForWrite(foreignTask).then(
      () => null,
      (error) => error
    );
    expect(foreignErr).toBeNotFoundError();
  });

  it('uses a custom resolver and still rejects a null session id', async () => {
    const hook = createRequireOwnSessionForWrite({
      resolveSessionId(context) {
        return context.data?.agent_id === agentId ? sessionId : null;
      },
    });
    const ok = {
      app: feathersApp(),
      method: 'setPrimary',
      data: { agent_id: agentId },
      params: { provider: 'rest', user: { id: ownerId } },
      service: { options: { name: 'agents' } },
    };
    expect(await hook(ok)).toBe(ok);

    const err = await hook({
      ...ok,
      params: { provider: 'rest', user: { id: otherId } },
    }).then(
      () => null,
      (error) => error
    );
    expect(err).toBeNotFoundError();

    const unresolved = await hook({ ...ok, data: {} }).then(
      () => null,
      (error) => error
    );
    expect(unresolved).toBeNotFoundError();
    expect(unresolved.message).toBe('Session not found');
  });
});
