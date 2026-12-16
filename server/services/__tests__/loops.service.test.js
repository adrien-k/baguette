/**
 * Integration tests for the loops Feathers service, against an in-memory SQLite DB.
 * `sessions` and `users` are stubbed: running a loop only needs to know that the right
 * session payload was handed over.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { BadRequest, NotFound } from 'feathers/errors';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { registerLoopsService } from '../feathers/loops.service.js';
import { directPromptTiedSessionLoopCompaction } from '../feathers/loop-compaction.ts';
import { claudeTiedSessionLoopCompaction } from '../../agent-sdks/claude/loop-compaction.ts';
import { mountAgentConfigs } from '../../test-utils/agent-sdks.js';
import { insertTestAgentConfig } from '../../test-utils/agent-configs.js';
import { registerAgentSdk } from '../../agent-sdks/registry.js';
import { getPRStatus } from '../github.js';

vi.mock('../github.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getPRStatus: vi.fn() };
});

const sessionsCreate = vi.fn(async (data) => ({ id: 77, ...data }));
const sessionsPatch = vi.fn(async (id, data) => ({ id, ...data }));
const usersGet = vi.fn(async (id) => ({ id, status: 'approved', access_token: 'gh-token' }));
const messagesCreate = vi.fn(async (data) => ({ id: 1, ...data }));
const queuedCreate = vi.fn(async (data) => ({ id: 2, ...data }));
const queuedRemove = vi.fn(async (id) => ({ id }));
const clearContext = vi.fn(async () => ({ ok: true }));

const params = (userId) => ({ provider: 'rest', user: { id: userId } });

/** Content of the nth `messages.create` / `queued-messages.create` call. */
const sentContent = (mock, index = 0) => {
  const parsed = JSON.parse(mock.mock.calls[index][0].message_json);
  if (typeof parsed.content === 'string') return parsed.content;
  return parsed.message?.content;
};

function makeApp(db) {
  const app = feathers();
  app.set('db', db);
  app.use(
    'sessions',
    { create: sessionsCreate, patch: sessionsPatch },
    { methods: ['create', 'patch'] }
  );
  app.use('users', { get: usersGet }, { methods: ['get'] });
  app.use('messages', { create: messagesCreate }, { methods: ['create'] });
  app.use(
    'queued-messages',
    { create: queuedCreate, remove: queuedRemove },
    { methods: ['create', 'remove'] }
  );
  mountAgentConfigs(app);
  app.use(
    'claude-agent',
    {
      prepareTiedSessionLoopCompaction: (args) => claudeTiedSessionLoopCompaction(app, args),
      clearContext,
    },
    { methods: ['prepareTiedSessionLoopCompaction', 'clearContext'] }
  );
  registerAgentSdk(app, { key: 'claude', label: 'Claude', servicePath: 'claude-agent' });
  app.use(
    'cursor-agent',
    {
      prepareTiedSessionLoopCompaction: (args) => directPromptTiedSessionLoopCompaction(app, args),
      clearContext,
    },
    { methods: ['prepareTiedSessionLoopCompaction', 'clearContext'] }
  );
  registerAgentSdk(app, { key: 'cursor', label: 'Cursor', servicePath: 'cursor-agent' });
  app.use(
    'pi-agent',
    {
      prepareTiedSessionLoopCompaction: (args) => directPromptTiedSessionLoopCompaction(app, args),
      clearContext,
    },
    { methods: ['prepareTiedSessionLoopCompaction', 'clearContext'] }
  );
  registerAgentSdk(app, { key: 'pi', label: 'Pi', servicePath: 'pi-agent' });
  registerLoopsService(app);
  return app;
}

const loopData = (overrides = {}) => ({
  repo_full_name: 'test/repo',
  base_branch: 'main',
  prompt: 'Check the dependencies',
  schedule_type: 'interval',
  interval_minutes: 60,
  agent_sdk: 'claude',
  model: 'sonnet',
  ...overrides,
});

describe('Loops service', () => {
  const db = createTestDb();

  let app;
  let aliceId;
  let bobId;

  beforeEach(async () => {
    vi.clearAllMocks();
    await db('users').insert([
      { github_id: 1, username: 'alice', access_token_encrypted: 'x', status: 'approved' },
      { github_id: 2, username: 'bob', access_token_encrypted: 'x', status: 'approved' },
    ]);
    aliceId = (await db('users').where({ username: 'alice' }).first()).id;
    bobId = (await db('users').where({ username: 'bob' }).first()).id;
    await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });

    app = makeApp(db);
    await app.setup();
  });

  describe('create', () => {
    it('stores the loop for the calling user and arms the first run', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));

      expect(loop.user_id).toBe(aliceId);
      expect(loop.repo_id).toBe((await db('repos').first()).id);
      expect(loop.enabled).toBe(true);
      expect(new Date(loop.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('serializes weekdays and reads them back as an array', async () => {
      const loop = await app.service('loops').create(
        loopData({
          schedule_type: 'weekly',
          interval_minutes: null,
          time_of_day: '09:00',
          days_of_week: [1, 3],
          timezone: 'Europe/Paris',
        }),
        params(aliceId)
      );

      expect(loop.days_of_week).toEqual([1, 3]);
      expect((await db('loops').where({ id: loop.id }).first()).days_of_week).toBe('[1,3]');
    });

    it('rejects an invalid recurrence', async () => {
      await expect(
        app.service('loops').create(loopData({ interval_minutes: 1 }), params(aliceId))
      ).rejects.toBeInstanceOf(BadRequest);
    });

    it('rejects an unknown repository', async () => {
      await expect(
        app.service('loops').create(loopData({ repo_full_name: 'nope/nope' }), params(aliceId))
      ).rejects.toBeNotFoundError();
    });

    it('creates a global loop without a repository', async () => {
      const loop = await app.service('loops').create(
        loopData({
          is_global: true,
          repo_full_name: undefined,
          base_branch: undefined,
        }),
        params(aliceId)
      );
      expect(loop.is_global).toBe(true);
      expect(loop.repo_id).toBeNull();
      expect(loop.create_new_branch).toBe(false);
      expect(loop.auto_push).toBe(false);
    });

    it('defaults create_new_branch to true for repository loops', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      expect(loop.create_new_branch).toBe(true);
    });

    it('defaults usage_limit_action to stop, stores wait/continue, and rejects unknown actions', async () => {
      const plain = await app.service('loops').create(loopData(), params(aliceId));
      expect(plain.usage_limit_action).toBe('stop');
      const waiter = await app
        .service('loops')
        .create(loopData({ usage_limit_action: 'wait' }), params(aliceId));
      expect(waiter.usage_limit_action).toBe('wait');
      await expect(
        app.service('loops').create(loopData({ usage_limit_action: 'pause' }), params(aliceId))
      ).rejects.toThrow(/usage_limit_action/);
      const patched = await app
        .service('loops')
        .patch(plain.id, { usage_limit_action: 'wait' }, params(aliceId));
      expect(patched.usage_limit_action).toBe('wait');
    });

    it('stores usage_limit (null = unlimited) and passes it to started sessions', async () => {
      const unlimited = await app.service('loops').create(loopData(), params(aliceId));
      expect(unlimited.usage_limit).toBeNull();
      const capped = await app
        .service('loops')
        .create(loopData({ usage_limit_action: 'continue', usage_limit: 0.5 }), params(aliceId));
      expect(capped.usage_limit).toBe(0.5);
      await expect(
        app.service('loops').create(loopData({ usage_limit: -1 }), params(aliceId))
      ).rejects.toThrow(/usage_limit/);
    });

    it('stores create_new_branch false for a repository loop', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ create_new_branch: false }), params(aliceId));
      expect(loop.create_new_branch).toBe(false);
    });

    it('stores user default_auto_load_skills when auto_load_skills is omitted', async () => {
      await db('users')
        .where({ id: aliceId })
        .update({ default_auto_load_skills: JSON.stringify(['Delegation and orchestration']) });
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      expect(loop.auto_load_skills).toEqual(['Delegation and orchestration']);
    });

    it('stores user default usage limits when usage limit fields are omitted', async () => {
      await db('users').where({ id: aliceId }).update({
        default_usage_limit_action: 'continue',
        default_usage_limit: 0.75,
      });
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      expect(loop.usage_limit_action).toBe('continue');
      expect(loop.usage_limit).toBe(0.75);
    });

    it('stores an explicit empty auto_load_skills list without filling defaults', async () => {
      await db('users')
        .where({ id: aliceId })
        .update({ default_auto_load_skills: JSON.stringify(['Delegation and orchestration']) });
      const loop = await app
        .service('loops')
        .create(loopData({ auto_load_skills: [] }), params(aliceId));
      expect(loop.auto_load_skills).toEqual([]);
    });

    it('forces auto_push off for local repository loops', async () => {
      await db('repos').insert({ full_name: 'local-loop', repo_path: '/tmp/local-loop' });
      const loop = await app
        .service('loops')
        .create(loopData({ repo_full_name: 'local-loop', auto_push: true }), params(aliceId));

      expect(loop.auto_push).toBe(false);
    });

    it('ignores client-supplied bookkeeping fields', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ user_id: bobId, last_error: 'injected' }), params(aliceId));

      expect(loop.user_id).toBe(aliceId);
      expect(loop.last_error).toBeNull();
    });

    it('ties the loop to an existing session when session_id is set', async () => {
      const sessionId = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'hi',
        status: 'completed',
        short_id: 'tied01',
        label: 'Tied session',
      });
      const loop = await app
        .service('loops')
        .create(
          loopData({ single_session: true, session_id: sessionId, name: 'Regular send' }),
          params(aliceId)
        );

      expect(loop.session_id).toBe(sessionId);
      expect(loop.single_session).toBe(true);
      expect(loop.created_from_session).toBe(true);
      expect(loop.session_link).toBe('strong');
      expect(loop.tied_session).toMatchObject({
        id: sessionId,
        label: 'Tied session',
      });
    });

    it('exposes a loose link to the last session a loop started', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      const sessionId = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'hi',
        status: 'completed',
        short_id: 'spawn1',
        label: 'Spawned session',
      });
      await db('loops').where({ id: loop.id }).update({ last_session_id: sessionId });

      const got = await app.service('loops').get(loop.id, params(aliceId));
      expect(got.created_from_session).toBe(false);
      expect(got.session_link).toBe('weak');
      expect(got.tied_session).toMatchObject({
        id: sessionId,
        label: 'Spawned session',
      });
    });

    it('rejects tying a loop to another user’s session', async () => {
      const sessionId = await insertTestSession(db, {
        user_id: bobId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'hi',
        status: 'completed',
        short_id: 'bobses',
      });
      await expect(
        app
          .service('loops')
          .create(loopData({ single_session: true, session_id: sessionId }), params(aliceId))
      ).rejects.toBeNotFoundError();
    });

    it('leaves a loop created disabled unscheduled', async () => {
      const loop = await app.service('loops').create(loopData({ enabled: false }), params(aliceId));
      expect(loop.enabled).toBe(false);
      expect(loop.next_run_at).toBeNull();
    });

    it('creates a manual loop with no next_run_at', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ schedule_type: 'manual' }), params(aliceId));
      expect(loop.schedule_type).toBe('manual');
      expect(loop.next_run_at).toBeNull();
      expect(loop.interval_minutes).toBeNull();
    });
  });

  describe('runNow', () => {
    it('runs an enabled loop on demand', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ schedule_type: 'manual' }), params(aliceId));
      sessionsCreate.mockClear();
      const result = await app.service('loops').runNow(loop.id, params(aliceId));
      expect(result.session_id).toBe(77);
      expect(sessionsCreate).toHaveBeenCalled();
    });

    it('rejects when the loop is paused', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ schedule_type: 'manual', enabled: false }), params(aliceId));
      await expect(app.service('loops').runNow(loop.id, params(aliceId))).rejects.toBeInstanceOf(
        BadRequest
      );
    });
  });

  describe('find / scoping', () => {
    it('finds global loops when is_global is a boolean or a REST string', async () => {
      const globalLoop = await app
        .service('loops')
        .create(
          loopData({ is_global: true, repo_full_name: undefined, base_branch: undefined }),
          params(aliceId)
        );
      await app.service('loops').create(loopData(), params(aliceId));

      const asBool = await app
        .service('loops')
        .find({ ...params(aliceId), query: { is_global: true } });
      expect(asBool.data.map((l) => l.id)).toEqual([globalLoop.id]);

      const asString = await app
        .service('loops')
        .find({ ...params(aliceId), query: { is_global: 'true' } });
      expect(asString.data.map((l) => l.id)).toEqual([globalLoop.id]);
    });

    it('only returns the caller’s loops', async () => {
      await app.service('loops').create(loopData(), params(aliceId));
      await app.service('loops').create(loopData({ prompt: 'bob task' }), params(bobId));

      const result = await app.service('loops').find(params(aliceId));
      expect(result.data).toHaveLength(1);
      expect(result.data[0].user_id).toBe(aliceId);
    });

    it('refuses to patch or remove another user’s loop', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));

      await expect(
        app.service('loops').patch(loop.id, { enabled: false }, params(bobId))
      ).rejects.toBeNotFoundError();
      await expect(app.service('loops').remove(loop.id, params(bobId))).rejects.toBeInstanceOf(
        NotFound
      );
    });

    it('lets another user get a shared loop but not patch it', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ is_shared: true }), params(aliceId));
      expect(loop.is_shared).toBe(true);
      expect(loop.owner).toMatchObject({ id: aliceId, username: 'alice' });

      const got = await app.service('loops').get(loop.id, params(bobId));
      expect(got.id).toBe(loop.id);

      const shared = await app
        .service('loops')
        .find({ ...params(bobId), query: { list_scope: 'shared' } });
      expect(shared.data.map((row) => row.id)).toContain(loop.id);

      await expect(
        app.service('loops').patch(loop.id, { enabled: false }, params(bobId))
      ).rejects.toBeNotFoundError();
    });

    it('copies is_shared onto spawned sessions and syncs a tied single-session', async () => {
      const loop = await app
        .service('loops')
        .create(loopData({ is_shared: true, enabled: false }), params(aliceId));
      const spawned = await app.service('loops')._startSession(loop, { id: aliceId });
      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ is_shared: true, loop_id: loop.id }),
        expect.anything()
      );
      expect(spawned.is_shared).toBe(true);

      const sessionId = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'tied',
        short_id: 'tiedsh',
        is_shared: 0,
      });
      const tied = await app
        .service('loops')
        .create(
          loopData({ single_session: true, session_id: sessionId, is_shared: false }),
          params(aliceId)
        );
      await app.service('loops').patch(tied.id, { is_shared: true }, params(aliceId));
      expect(sessionsPatch).toHaveBeenCalledWith(
        sessionId,
        { is_shared: true },
        expect.objectContaining({ user: { id: aliceId } })
      );
    });

    it('nullifies loop_id on sessions spawned by the loop when it is deleted', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      const spawnedId = await seedSession({ short_id: 'spawn1', loop_id: loop.id });
      const otherLoopId = (
        await app.service('loops').create(loopData({ prompt: 'other' }), params(aliceId))
      ).id;
      const otherSessionId = await seedSession({ short_id: 'spawn2', loop_id: otherLoopId });

      await app.service('loops').remove(loop.id, params(aliceId));

      expect(await db('loops').where({ id: loop.id }).first()).toBeUndefined();
      expect((await db('sessions').where({ id: spawnedId }).first()).loop_id).toBeNull();
      expect((await db('sessions').where({ id: otherSessionId }).first()).loop_id).toBe(
        otherLoopId
      );
    });

    const seedSession = async (overrides = {}) => {
      const id = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'hi',
        status: 'completed',
        short_id: `s${Math.random().toString(16).slice(2, 8)}`,
        ...overrides,
      });
      return id;
    };

    it('lists a session-created loop while that session is active', async () => {
      const sessionId = await seedSession({ short_id: 'live01' });
      const loop = await app
        .service('loops')
        .create(loopData({ session_id: sessionId, name: 'Regular send' }), params(aliceId));

      const result = await app.service('loops').find(params(aliceId));
      expect(result.data.map((l) => l.id)).toContain(loop.id);
      await expect(app.service('loops').get(loop.id, params(aliceId))).resolves.toMatchObject({
        id: loop.id,
      });
    });

    it('hides a session-created loop once that session is archived', async () => {
      const sessionId = await seedSession({ short_id: 'arch01' });
      const loop = await app
        .service('loops')
        .create(loopData({ session_id: sessionId, name: 'Regular send' }), params(aliceId));
      await db('sessions')
        .where({ id: sessionId })
        .update({ archived_at: new Date().toISOString() });

      const result = await app.service('loops').find(params(aliceId));
      expect(result.data.map((l) => l.id)).not.toContain(loop.id);
      await expect(app.service('loops').get(loop.id, params(aliceId))).rejects.toMatchObject({
        name: 'NotFound',
      });
      expect(await db('loops').where({ id: loop.id }).first()).toBeTruthy();
    });

    it('still lists a standalone loop after the session it started is archived', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      const sessionId = await seedSession({
        short_id: 'spawn2',
        archived_at: new Date().toISOString(),
      });
      await db('loops')
        .where({ id: loop.id })
        .update({ session_id: sessionId, last_session_id: sessionId });

      const result = await app.service('loops').find(params(aliceId));
      expect(result.data.map((l) => l.id)).toContain(loop.id);
    });
  });

  describe('patch', () => {
    it('clears the next run when disabled and re-arms when enabled again', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));

      const disabled = await app
        .service('loops')
        .patch(loop.id, { enabled: false }, params(aliceId));
      expect(disabled.next_run_at).toBeNull();

      const enabled = await app.service('loops').patch(loop.id, { enabled: true }, params(aliceId));
      expect(new Date(enabled.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('toggles create_new_branch without touching other fields', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      const off = await app
        .service('loops')
        .patch(loop.id, { create_new_branch: false }, params(aliceId));
      expect(off.create_new_branch).toBe(false);
      expect(off.auto_push).toBe(loop.auto_push);
      const on = await app
        .service('loops')
        .patch(loop.id, { create_new_branch: true }, params(aliceId));
      expect(on.create_new_branch).toBe(true);
    });

    it('recomputes the next run when the recurrence changes', async () => {
      const loop = await app.service('loops').create(loopData(), params(aliceId));
      const patched = await app
        .service('loops')
        .patch(loop.id, { interval_minutes: 1440 }, params(aliceId));

      const deltaMinutes = (new Date(patched.next_run_at) - Date.now()) / 60_000;
      expect(deltaMinutes).toBeGreaterThan(1400);
    });

    it('validates a partial recurrence change against the stored one', async () => {
      const loop = await app.service('loops').create(
        loopData({
          schedule_type: 'weekly',
          interval_minutes: null,
          time_of_day: '09:00',
          days_of_week: [1],
        }),
        params(aliceId)
      );

      await expect(
        app.service('loops').patch(loop.id, { days_of_week: [] }, params(aliceId))
      ).rejects.toBeInstanceOf(BadRequest);

      const patched = await app
        .service('loops')
        .patch(loop.id, { days_of_week: [2, 4] }, params(aliceId));
      expect(patched.days_of_week).toEqual([2, 4]);
      expect(patched.time_of_day).toBe('09:00');
    });
  });

  describe('runDue', () => {
    const makeDueLoop = async (overrides = {}) => {
      const loop = await app.service('loops').create(loopData(overrides), params(aliceId));
      await db('loops')
        .where({ id: loop.id })
        .update({ next_run_at: new Date(Date.now() - 60_000).toISOString() });
      return loop;
    };

    it('auto-pauses when the loop budget is already spent', async () => {
      const loop = await makeDueLoop({ max_budget_usd: 1, budget_period: 'total', name: 'Capped' });
      const sessionId = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        loop_id: loop.id,
        short_id: 'cap001',
        status: 'completed',
        initial_prompt: 'x',
      });
      await db('usage').insert({
        session_id: sessionId,
        user_id: aliceId,
        repo_full_name: 'test/repo',
        cost_usd: 4,
        agent_sdk: 'claude',
        created_at: new Date().toISOString(),
      });
      sessionsCreate.mockClear();

      const results = await app.service('loops').runDue();

      expect(results).toEqual([
        expect.objectContaining({
          loop_id: loop.id,
          error: expect.stringMatching(/Budget exceeded/),
        }),
      ]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.enabled).toBeFalsy();
      expect(row.last_error).toMatch(/Loop budget/);
    });

    it('auto-pauses when the owner daily budget is already spent', async () => {
      await db('users').where({ id: aliceId }).update({ daily_budget_usd: 1 });
      const loop = await makeDueLoop({ name: 'Owner cap' });
      const sessionId = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        short_id: 'cap002',
        status: 'completed',
        initial_prompt: 'x',
      });
      await db('usage').insert({
        session_id: sessionId,
        user_id: aliceId,
        repo_full_name: 'test/repo',
        cost_usd: 3,
        agent_sdk: 'claude',
        created_at: new Date().toISOString(),
      });
      sessionsCreate.mockClear();

      const results = await app.service('loops').runDue();

      expect(results[0].error).toMatch(/Daily user budget/);
      expect(sessionsCreate).not.toHaveBeenCalled();
      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.enabled).toBeFalsy();
      expect(row.last_error).toMatch(/Daily user budget/);
    });

    it('creates a session from the loop template and re-arms it', async () => {
      const cursorConfigId = await insertTestAgentConfig(db, aliceId, {
        sdk: 'cursor',
        apiKey: 'cursor-loop-key',
      });
      const loop = await makeDueLoop({
        agent_config_id: cursorConfigId,
        agent_sdk: 'cursor',
        model: 'composer-1',
        auto_push: false,
        plugins: ['plugin-a'],
      });

      const results = await app.service('loops').runDue();

      expect(results).toEqual([{ loop_id: loop.id, session_id: 77 }]);
      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          loop_id: loop.id,
          label: 'Check the dependencies #1',
          repo_full_name: 'test/repo',
          base_branch: 'main',
          initial_prompt: 'Check the dependencies',
          agent_config_id: cursorConfigId,
          agent_sdk: 'cursor',
          model: 'composer-1',
          auto_push: false,
          plugins: ['plugin-a'],
        }),
        expect.objectContaining({
          user: { id: aliceId, status: 'approved', access_token: 'gh-token' },
        })
      );

      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.last_session_id).toBe(77);
      expect(row.last_run_at).toBeTruthy();
      expect(new Date(row.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('names spawned sessions after the loop (with a counter for multi-session loops)', async () => {
      const loop = await makeDueLoop({ name: 'Weekly audit' });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Weekly audit #1' }),
        expect.anything()
      );

      sessionsCreate.mockClear();
      await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        loop_id: loop.id,
        short_id: 'prev01',
        status: 'completed',
        initial_prompt: 'x',
        label: 'Weekly audit #1',
      });
      await db('loops')
        .where({ id: loop.id })
        .update({ next_run_at: new Date(Date.now() - 60_000).toISOString() });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Weekly audit #2' }),
        expect.anything()
      );
    });

    it('uses only the loop name for single-session loops that spawn a new session', async () => {
      await makeDueLoop({ name: 'Daily sweep', single_session: true });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Daily sweep' }),
        expect.anything()
      );
    });

    it('passes the loop usage_limit_action to every session it starts', async () => {
      await makeDueLoop({ usage_limit_action: 'continue', usage_limit: 0.5 });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ usage_limit_action: 'continue', usage_limit: 0.5 }),
        expect.anything()
      );
    });

    it('starts the session on the base branch when create_new_branch is off', async () => {
      await makeDueLoop({ create_new_branch: false });
      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ base_branch: 'main', create_new_branch: false }),
        expect.anything()
      );
    });

    it('passes loop auto_load_skills to spawned sessions, not current user defaults', async () => {
      await db('users')
        .where({ id: aliceId })
        .update({ default_auto_load_skills: JSON.stringify(['Other default']) });
      const loop = await makeDueLoop({ auto_load_skills: ['Pinned skill'] });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          loop_id: loop.id,
          auto_load_skills: ['Pinned skill'],
        }),
        expect.anything()
      );
      await db('users')
        .where({ id: aliceId })
        .update({ default_auto_load_skills: JSON.stringify(['Changed default']) });
      sessionsCreate.mockClear();
      await db('loops')
        .where({ id: loop.id })
        .update({ next_run_at: new Date(Date.now() - 60_000).toISOString() });
      await app.service('loops').runDue();
      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ auto_load_skills: ['Pinned skill'] }),
        expect.anything()
      );
    });

    it('does not inject user default skills when the loop has no preload skills', async () => {
      await db('users')
        .where({ id: aliceId })
        .update({ default_auto_load_skills: JSON.stringify(['Fresh default']) });
      const loop = await makeDueLoop({ auto_load_skills: [] });
      await app.service('loops').runDue();
      const payload = sessionsCreate.mock.calls.at(-1)?.[0];
      expect(payload.loop_id).toBe(loop.id);
      expect(payload.auto_load_skills).toBeUndefined();
    });

    it('reuses the loop MCP snapshot instead of current defaults', async () => {
      const [serverId] = await db('user_mcp_servers').insert({
        user_id: aliceId,
        name: 'docs',
        transport: 'http',
        url: 'https://mcp.example/docs',
        enabled: 0,
      });
      const loop = await makeDueLoop({
        mcp_servers: { [serverId]: true },
      });
      await db('user_mcp_servers').insert({
        user_id: aliceId,
        name: 'later',
        transport: 'http',
        url: 'https://mcp.example/later',
        enabled: 1,
      });

      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          loop_id: loop.id,
          mcp_servers: { [String(serverId)]: true },
          mcp_servers_locked: true,
        }),
        expect.anything()
      );
    });

    it('skips disabled loops and loops that are not due yet', async () => {
      await app.service('loops').create(loopData(), params(aliceId)); // due in an hour
      const disabled = await makeDueLoop();
      await app.service('loops').patch(disabled.id, { enabled: false }, params(aliceId));

      expect(await app.service('loops').runDue()).toEqual([]);
      expect(sessionsCreate).not.toHaveBeenCalled();
    });

    it('records the failure and still re-arms when the session cannot be created', async () => {
      const loop = await makeDueLoop();
      sessionsCreate.mockRejectedValueOnce(new Error('branch already in use'));

      const results = await app.service('loops').runDue();

      expect(results[0].error).toBe('branch already in use');
      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.last_error).toBe('branch already in use');
      expect(new Date(row.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('disables a loop whose stored recurrence is no longer valid', async () => {
      const loop = await makeDueLoop();
      await db('loops').where({ id: loop.id }).update({ schedule_type: 'bogus' });

      await app.service('loops').runDue();

      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.enabled).toBeFalsy();
      expect(row.last_error).toMatch(/schedule_type/);
      expect(sessionsCreate).not.toHaveBeenCalled();
    });

    it('skips loops owned by revoked or pending users without spawning sessions or sending messages', async () => {
      const revokedLoop = await makeDueLoop({ name: 'Revoked user loop' });
      usersGet.mockResolvedValueOnce({
        id: aliceId,
        status: 'revoked',
        access_token: 'gh-token',
      });

      const revokedResults = await app.service('loops').runDue();
      expect(revokedResults).toEqual([
        {
          loop_id: revokedLoop.id,
          skipped: 'Loop owner is not approved — skipped this occurrence',
        },
      ]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(messagesCreate).not.toHaveBeenCalled();
      const revokedRow = await db('loops').where({ id: revokedLoop.id }).first();
      expect(revokedRow.last_error).toBe('Loop owner is not approved — skipped this occurrence');

      const pendingLoop = await makeDueLoop({ name: 'Pending user loop' });
      usersGet.mockResolvedValueOnce({
        id: aliceId,
        status: 'pending',
        access_token: 'gh-token',
      });

      const pendingResults = await app.service('loops').runDue();
      expect(pendingResults).toEqual([
        {
          loop_id: pendingLoop.id,
          skipped: 'Loop owner is not approved — skipped this occurrence',
        },
      ]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(messagesCreate).not.toHaveBeenCalled();
    });
  });

  describe('runDue — single session mode', () => {
    const seedSession = async (overrides = {}) => {
      const id = await insertTestSession(db, {
        user_id: aliceId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Check the dependencies',
        status: 'completed',
        short_id: `s${Math.random().toString(16).slice(2, 8)}`,
        ...overrides,
      });
      return id;
    };

    const makeDueSingleSessionLoop = async (overrides = {}) => {
      const loop = await app
        .service('loops')
        .create(loopData({ single_session: true, ...overrides }), params(aliceId));
      await db('loops')
        .where({ id: loop.id })
        .update({ next_run_at: new Date(Date.now() - 60_000).toISOString() });
      return loop;
    };

    it('starts and ties a session on the first run', async () => {
      const loop = await makeDueSingleSessionLoop();

      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledOnce();
      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.session_id).toBe(77);
      expect(row.last_session_id).toBe(77);
    });

    it('prepends initial_message only when starting a new session on a single-session loop', async () => {
      const loop = await makeDueSingleSessionLoop({
        initial_message: 'Read CONTRIBUTING.md first.',
      });

      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledOnce();
      expect(sessionsCreate.mock.calls[0][0].initial_prompt).toBe(
        'Read CONTRIBUTING.md first.\n\nCheck the dependencies'
      );

      // Subsequent run in the tied session sends only the regular prompt.
      const sessionId = await seedSession();
      await db('loops')
        .where({ id: loop.id })
        .update({
          session_id: sessionId,
          next_run_at: new Date(Date.now() - 60_000).toISOString(),
        });
      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledOnce();
      expect(sentContent(queuedCreate)).toBe('Check the dependencies');
    });

    it('stores context options only for single-session loops', async () => {
      const ignored = await app
        .service('loops')
        .create(
          loopData({ clear_context: true, limit_context_to_last_message: true }),
          params(aliceId)
        );
      expect(ignored.clear_context).toBe(false);
      expect(ignored.limit_context_to_last_message).toBe(false);

      const loop = await app.service('loops').create(
        loopData({
          single_session: true,
          clear_context: true,
          limit_context_to_last_message: true,
        }),
        params(aliceId)
      );
      expect(loop.clear_context).toBe(true);
      expect(loop.limit_context_to_last_message).toBe(true);

      const clearedOnly = await app
        .service('loops')
        .create(loopData({ single_session: true, clear_context: true }), params(aliceId));
      expect(clearedOnly.clear_context).toBe(true);
      expect(clearedOnly.limit_context_to_last_message).toBe(false);

      const off = await app
        .service('loops')
        .patch(loop.id, { single_session: false }, params(aliceId));
      expect(off.single_session).toBe(false);
      expect(off.clear_context).toBe(false);
      expect(off.limit_context_to_last_message).toBe(false);
    });

    it('clears context and posts the last assistant message before the prompt', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      const [messageId] = await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'I updated the lockfile.' }],
        }),
      });
      const loop = await makeDueSingleSessionLoop({
        clear_context: true,
        limit_context_to_last_message: true,
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      const results = await app.service('loops').runDue();

      expect(results).toEqual([{ loop_id: loop.id, session_id: sessionId }]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(queuedCreate).not.toHaveBeenCalled();
      expect(clearContext).toHaveBeenCalledWith({ agentId: builder.id, userId: aliceId }, {});
      expect(clearContext.mock.invocationCallOrder[0]).toBeLessThan(
        messagesCreate.mock.invocationCallOrder[0]
      );
      expect(messagesCreate).toHaveBeenCalledTimes(2);
      expect(JSON.parse(messagesCreate.mock.calls[0][0].message_json)).toMatchObject({
        type: 'system',
        subtype: 'carried_assistant',
        source_message_id: messageId,
        status: 'Previous assistant message',
      });
      expect(JSON.parse(messagesCreate.mock.calls[1][0].message_json)).toMatchObject({
        type: 'user',
        subtype: 'loop',
        content: 'Check the dependencies',
        carried_message_id: messageId,
      });
    });

    it('reposts the final assistant message from the last loop run, ignoring an in-between conversation', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        subtype: 'loop',
        turn_id: 1,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          source: 'loop',
          subtype: 'loop',
          content: 'Check the dependencies',
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        turn_id: 1,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'First loop reply.' }],
        }),
      });
      const [lastLoopReplyId] = await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        turn_id: 1,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Final loop reply.' }],
        }),
      });
      // In-between human conversation after the loop run.
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        turn_id: 2,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Quick side question' },
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        turn_id: 2,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Side conversation reply.' }],
        }),
      });

      const loop = await makeDueSingleSessionLoop({
        clear_context: true,
        limit_context_to_last_message: true,
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(messagesCreate).toHaveBeenCalledTimes(2);
      expect(JSON.parse(messagesCreate.mock.calls[0][0].message_json)).toMatchObject({
        type: 'system',
        subtype: 'carried_assistant',
        source_message_id: lastLoopReplyId,
      });
      expect(JSON.parse(messagesCreate.mock.calls[1][0].message_json)).toMatchObject({
        type: 'user',
        subtype: 'loop',
        carried_message_id: lastLoopReplyId,
      });
    });

    it('reposts the final assistant message from the last loop run when turn_id is null', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        subtype: 'loop',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          source: 'loop',
          subtype: 'loop',
          content: 'Check the dependencies',
        }),
      });
      const [lastLoopReplyId] = await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Final loop reply without turn_id.' }],
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Side question' },
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Side reply.' }],
        }),
      });

      const loop = await makeDueSingleSessionLoop({
        clear_context: true,
        limit_context_to_last_message: true,
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(messagesCreate).toHaveBeenCalledTimes(2);
      expect(JSON.parse(messagesCreate.mock.calls[0][0].message_json)).toMatchObject({
        type: 'system',
        subtype: 'carried_assistant',
        source_message_id: lastLoopReplyId,
      });
    });

    it('does not repost an in-between reply when the last loop run had no assistant message', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        subtype: 'loop',
        turn_id: 1,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          source: 'loop',
          subtype: 'loop',
          content: 'Check the dependencies',
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'user',
        turn_id: 2,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Side question' },
        }),
      });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        turn_id: 2,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Side reply.' }],
        }),
      });

      const loop = await makeDueSingleSessionLoop({
        clear_context: true,
        limit_context_to_last_message: true,
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(messagesCreate).toHaveBeenCalledOnce();
      expect(
        JSON.parse(messagesCreate.mock.calls[0][0].message_json).carried_message_id
      ).toBeUndefined();
    });

    it('clears context and sends only the prompt when the tied session has no assistant message', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      const loop = await makeDueSingleSessionLoop({
        clear_context: true,
        limit_context_to_last_message: true,
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(clearContext).toHaveBeenCalledWith({ agentId: builder.id, userId: aliceId }, {});
      expect(messagesCreate).toHaveBeenCalledOnce();
      expect(JSON.parse(messagesCreate.mock.calls[0][0].message_json)).toMatchObject({
        type: 'user',
        subtype: 'loop',
        content: 'Check the dependencies',
      });
      expect(
        JSON.parse(messagesCreate.mock.calls[0][0].message_json).carried_message_id
      ).toBeUndefined();
    });

    it('clears context without carrying the last assistant message', async () => {
      const sessionId = await seedSession();
      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: builder.id,
        type: 'assistant',
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Leftover reply' }],
        }),
      });
      const loop = await makeDueSingleSessionLoop({ clear_context: true });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(clearContext).toHaveBeenCalledWith({ agentId: builder.id, userId: aliceId }, {});
      expect(messagesCreate).toHaveBeenCalledOnce();
      expect(JSON.parse(messagesCreate.mock.calls[0][0].message_json)).toMatchObject({
        type: 'user',
        subtype: 'loop',
        content: 'Check the dependencies',
      });
      expect(messagesCreate.mock.calls[0][0].type).not.toBe('system');
    });

    it('compacts then re-sends the prompt into the tied session on later runs', async () => {
      const sessionId = await seedSession();
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      const results = await app.service('loops').runDue();

      expect(results).toEqual([{ loop_id: loop.id, session_id: sessionId }]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(sentContent(messagesCreate)).toBe('/compact');
      expect(messagesCreate.mock.calls[0][0]).toMatchObject({
        session_id: sessionId,
        subtype: 'baguette',
      });
      // The prompt is queued, so it only goes out once compaction has finished.
      expect(sentContent(queuedCreate)).toBe('Check the dependencies');
      expect(queuedCreate.mock.invocationCallOrder[0]).toBeLessThan(
        messagesCreate.mock.invocationCallOrder[0]
      );
    });

    it('attaches the loop model to the tied-session prompt', async () => {
      const sessionId = await seedSession();
      const loop = await makeDueSingleSessionLoop({ model: 'sonnet' });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      const builder = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
      expect(queuedCreate.mock.calls[0][0]).toMatchObject({
        session_id: sessionId,
        agent_id: builder.id,
        agent_sdk: 'claude',
        model: 'sonnet',
      });
    });

    it('takes the queued prompt back out if compaction cannot be started', async () => {
      const sessionId = await seedSession();
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });
      messagesCreate.mockRejectedValueOnce(new Error('session is gone'));

      const results = await app.service('loops').runDue();

      expect(results[0].error).toBe('session is gone');
      expect(queuedRemove).toHaveBeenCalledWith(2, expect.anything());
    });

    it('sends only the prompt for a cursor session, which has no compaction', async () => {
      const cursorConfigId = await insertTestAgentConfig(db, aliceId, {
        sdk: 'cursor',
        apiKey: 'cursor-single-key',
      });
      const sessionId = await seedSession({
        agent_sdk: 'cursor',
        agent_config_id: cursorConfigId,
      });
      const loop = await makeDueSingleSessionLoop({
        agent_config_id: cursorConfigId,
        agent_sdk: 'cursor',
      });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(queuedCreate).not.toHaveBeenCalled();
      expect(messagesCreate).toHaveBeenCalledOnce();
      expect(sentContent(messagesCreate)).toBe('Check the dependencies');
    });

    it('sends only the prompt for a pi session (no /compact)', async () => {
      const sessionId = await seedSession({ agent_sdk: 'pi' });
      const loop = await makeDueSingleSessionLoop({ agent_sdk: 'pi' });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(queuedCreate).not.toHaveBeenCalled();
      expect(messagesCreate).toHaveBeenCalledOnce();
      expect(sentContent(messagesCreate)).toBe('Check the dependencies');
    });

    it('skips the run while the tied session is mid-turn', async () => {
      const sessionId = await seedSession({ status: 'running', pr_number: 12, pr_status: 'open' });
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      const results = await app.service('loops').runDue();

      expect(results[0].skipped).toMatch(/still in progress/);
      expect(getPRStatus).not.toHaveBeenCalled();
      expect(messagesCreate).not.toHaveBeenCalled();
      expect(queuedCreate).not.toHaveBeenCalled();
      // Still re-armed, so the loop picks up again at its next slot.
      const row = await db('loops').where({ id: loop.id }).first();
      expect(new Date(row.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('skips the run when the loop model SDK does not match the tied session builder', async () => {
      const sessionId = await seedSession({ status: 'completed' });
      const loop = await makeDueSingleSessionLoop({ agent_sdk: 'pi' });
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      const results = await app.service('loops').runDue();

      expect(results[0].skipped).toMatch(/agent SDK "pi".*builder runs "claude"/);
      expect(messagesCreate).not.toHaveBeenCalled();
      expect(queuedCreate).not.toHaveBeenCalled();
      // Still re-armed, so the loop picks up again once the model is fixed.
      const row = await db('loops').where({ id: loop.id }).first();
      expect(new Date(row.next_run_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('skips the run while the tied session is provisioning or archiving', async () => {
      for (const status of ['provisioning', 'archiving']) {
        messagesCreate.mockClear();
        queuedCreate.mockClear();
        const sessionId = await seedSession({ status });
        const loop = await makeDueSingleSessionLoop();
        await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

        const results = await app.service('loops').runDue();

        expect(results[0].skipped).toMatch(/provisioning or archiving/);
        expect(messagesCreate).not.toHaveBeenCalled();
        expect(queuedCreate).not.toHaveBeenCalled();
      }
    });

    it('starts a fresh session when the tied one was archived', async () => {
      const sessionId = await seedSession({ archived_at: new Date().toISOString() });
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

      await app.service('loops').runDue();

      expect(sessionsCreate).toHaveBeenCalledOnce();
      expect(messagesCreate).not.toHaveBeenCalled();
      const row = await db('loops').where({ id: loop.id }).first();
      expect(row.session_id).toBe(77);
    });

    it('starts a fresh session when the tied session PR was merged or closed', async () => {
      for (const pr_status of ['merged', 'closed']) {
        sessionsCreate.mockClear();
        messagesCreate.mockClear();
        getPRStatus.mockClear();
        const sessionId = await seedSession({ pr_number: 12, pr_status });
        const loop = await makeDueSingleSessionLoop();
        await db('loops').where({ id: loop.id }).update({ session_id: sessionId });

        await app.service('loops').runDue();

        expect(getPRStatus).not.toHaveBeenCalled();
        expect(sessionsCreate).toHaveBeenCalledOnce();
        expect(messagesCreate).not.toHaveBeenCalled();
        const row = await db('loops').where({ id: loop.id }).first();
        expect(row.session_id).toBe(77);
      }
    });

    it('starts a fresh session when GitHub reports the tied PR was merged', async () => {
      const sessionId = await seedSession({ pr_number: 12, pr_status: 'open' });
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });
      getPRStatus.mockResolvedValueOnce('merged');

      await app.service('loops').runDue();

      expect(getPRStatus).toHaveBeenCalledWith('gh-token', 'test/repo', 12);
      expect(sessionsPatch).toHaveBeenCalledWith(
        sessionId,
        { pr_status: 'merged' },
        expect.objectContaining({ user: { id: aliceId } })
      );
      expect(sessionsCreate).toHaveBeenCalledOnce();
      expect(messagesCreate).not.toHaveBeenCalled();
    });

    it('starts a fresh session when GitHub reports the tied PR was closed', async () => {
      const sessionId = await seedSession({ pr_number: 12, pr_status: 'open' });
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });
      getPRStatus.mockResolvedValueOnce('closed');

      await app.service('loops').runDue();

      expect(getPRStatus).toHaveBeenCalledWith('gh-token', 'test/repo', 12);
      expect(sessionsPatch).toHaveBeenCalledWith(
        sessionId,
        { pr_status: 'closed' },
        expect.objectContaining({ user: { id: aliceId } })
      );
      expect(sessionsCreate).toHaveBeenCalledOnce();
      expect(messagesCreate).not.toHaveBeenCalled();
    });

    it('compacts in the tied session when GitHub PR status refresh fails', async () => {
      const sessionId = await seedSession({ pr_number: 12, pr_status: 'open' });
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: sessionId });
      getPRStatus.mockRejectedValueOnce(new Error('rate limited'));

      const results = await app.service('loops').runDue();

      expect(results).toEqual([{ loop_id: loop.id, session_id: sessionId }]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(sentContent(messagesCreate)).toBe('/compact');
    });

    it('does not run a session-created loop whose session is archived', async () => {
      const sessionId = await seedSession({ short_id: 'from01' });
      const loop = await makeDueSingleSessionLoop({ session_id: sessionId });
      expect(loop.created_from_session).toBe(true);
      await db('sessions')
        .where({ id: sessionId })
        .update({ archived_at: new Date().toISOString() });

      const results = await app.service('loops').runDue();

      expect(results).toEqual([]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(messagesCreate).not.toHaveBeenCalled();
      expect(await db('loops').where({ id: loop.id }).first()).toMatchObject({
        session_id: sessionId,
        last_run_at: null,
      });
    });

    it('runs a session-created loop while that session is active', async () => {
      const sessionId = await seedSession({ short_id: 'from02' });
      const loop = await makeDueSingleSessionLoop({ session_id: sessionId });

      const results = await app.service('loops').runDue();

      expect(results).toEqual([{ loop_id: loop.id, session_id: sessionId }]);
      expect(sessionsCreate).not.toHaveBeenCalled();
      expect(sentContent(messagesCreate)).toBe('/compact');
    });

    it('unties the loop when single-session mode is switched off and back on', async () => {
      const loop = await makeDueSingleSessionLoop();
      await db('loops').where({ id: loop.id }).update({ session_id: 42 });

      const off = await app
        .service('loops')
        .patch(loop.id, { single_session: false }, params(aliceId));
      expect(off.session_id).toBeNull();
    });
  });
});
