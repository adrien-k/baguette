/**
 * `agent_observers` wake-ups: an observed agent's turn end posts a summary back to
 * each observer agent (subagent parent pairs and cross-session watches alike).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { useClaudeAgentStub } from '../../test-utils/agent-sdks.js';
import { notifyAgentStopped, setAgentTurnTerminal } from '../agent-turn-patch.js';
import { notifyAgentObservers } from '../agent-observers-notify.js';
import { insertAgentObserver } from '../agents-db.js';
import { registerReviewAgentTurn } from '../review-agent-turn.js';
import { insertTestAgentConfig } from '../../test-utils/agent-configs.js';

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  };
});

const db = createTestDb();

function parseUserPayload(row) {
  return JSON.parse(row.message_json);
}

function makeApp(dbRef, { handleMessageCreated } = {}) {
  const app = feathers();
  app.set('db', dbRef);
  registerSessionsService(app);
  registerAgentsService(app);
  useClaudeAgentStub(
    app,
    { handleMessageCreated: handleMessageCreated ?? vi.fn().mockResolvedValue(undefined) },
    ['handleMessageCreated']
  );
  registerQueuedMessagesService(app);
  registerMessagesService(app);
  return app;
}

let app;
let userId;
let sessionId;
let primaryId;
let handleMessageCreated;

async function insertSubagent(fields) {
  const primary = await db('agents').where({ id: primaryId }).first();
  const [id] = await db('agents').insert({
    session_id: sessionId,
    ref: fields.ref ?? 2,
    name: fields.name ?? 'Helper',
    agent_type: 'subagent',
    is_primary: 0,
    status: fields.status ?? 'running',
    agent_config_id: primary.agent_config_id,
    agent_sdk: 'claude',
    model: 'sonnet',
    current_turn_id: 0,
    parent_agent_id: fields.parent_agent_id ?? primaryId,
    ...(fields.parent_turn_id != null ? { parent_turn_id: fields.parent_turn_id } : {}),
  });
  if (fields.observed) {
    await insertAgentObserver(db, { agentId: id, observerAgentId: fields.observed });
  }
  return id;
}

const agentRow = async (id) => db('agents').where({ id }).first();

beforeEach(async () => {
  handleMessageCreated = vi.fn().mockResolvedValue(undefined);
  await db('users').insert({ github_id: 701, username: 'hold-tester', status: 'approved' });
  const user = await db('users').where({ username: 'hold-tester' }).first();
  userId = user.id;

  await db('repos').insert({ full_name: 'test/hold-repo', repo_path: '/tmp/hold-repo' });
  const repo = await db('repos').where({ full_name: 'test/hold-repo' }).first();

  sessionId = await insertTestSession(db, {
    user_id: userId,
    repo_id: repo.id,
    repo_full_name: 'test/hold-repo',
    base_branch: 'main',
    short_id: 'hold01',
    initial_prompt: 'Hold test',
    status: 'stopped',
  });
  primaryId = await db('agents')
    .where({ session_id: sessionId, is_primary: 1 })
    .first()
    .then((r) => r.id);
  await db('agents').where({ id: primaryId }).update({ status: 'running', current_turn_id: 1 });

  app = makeApp(db, { handleMessageCreated });
  await app.setup();
});

describe('agent_observers wake-ups', () => {
  it('posts a wake message with the result when the subagent completes', async () => {
    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: childId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All done, tests pass.' }] },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

    expect((await agentRow(primaryId)).status).toBe('running');

    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(1);
    const payload = parseUserPayload(rows[0]);
    expect(rows[0].agent_id).toBe(primaryId);
    expect(payload.title).toBe('Subagent Helper finished');
    expect(payload.content).toContain('finished with status completed');
    expect(payload.content).toContain('All done, tests pass.');
    expect(handleMessageCreated).toHaveBeenCalledTimes(1);
  });

  it('summarizes Cursor assistant blocks and skips a thinking-only trailing row', async () => {
    const childId = await insertSubagent({ ref: 6, observed: primaryId });
    await db('agents').where({ id: childId }).update({ active_turn_id: 2, status: 'running' });
    await db('session_messages').insert([
      {
        session_id: sessionId,
        agent_id: childId,
        turn_id: 1,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Previous turn summary.' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      },
      {
        session_id: sessionId,
        agent_id: childId,
        turn_id: 2,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Shipped the formatter.' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      },
      {
        session_id: sessionId,
        agent_id: childId,
        turn_id: 2,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          blocks: [{ type: 'thinking', thinking: 'done' }],
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      },
    ]);

    await setAgentTurnTerminal(app, { id: childId, active_turn_id: 2 }, userId, 'completed');

    const payload = parseUserPayload(
      await db('session_messages').where({ session_id: sessionId, type: 'user' }).first()
    );
    expect(payload.content).toContain('Shipped the formatter.');
    expect(payload.content).not.toContain('Previous turn summary.');
    expect(payload.content).not.toContain('No assistant message was recorded');
  });

  it('does not reuse an earlier turn when this turn recorded no assistant text', async () => {
    const childId = await insertSubagent({ ref: 7, name: 'Empty', observed: primaryId });
    await db('agents').where({ id: childId }).update({ active_turn_id: 2, status: 'running' });
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: childId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        blocks: [{ type: 'text', text: 'Earlier reply.' }],
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: childId, active_turn_id: 2 }, userId, 'completed');

    const payload = parseUserPayload(
      await db('session_messages').where({ session_id: sessionId, type: 'user' }).first()
    );
    expect(payload.content).toContain('No assistant message was recorded for the turn.');
    expect(payload.content).not.toContain('Earlier reply.');
  });

  it('notifies the parent when the subagent turn failed', async () => {
    const childId = await insertSubagent({ ref: 3, name: 'Flaky', observed: primaryId });
    await setAgentTurnTerminal(app, { id: childId }, userId, 'failed');

    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(1);
    expect(parseUserPayload(rows[0]).content).toContain(
      'Subagent #3 "Flaky" finished with status failed'
    );
  });

  it('includes the failure error in the parent wake-up', async () => {
    const childId = await insertSubagent({ ref: 3, name: 'Flaky', observed: primaryId });
    await setAgentTurnTerminal(app, { id: childId }, userId, 'failed', {
      error_message: 'You have hit your usage limit.',
    });

    const payload = parseUserPayload(
      await db('session_messages').where({ session_id: sessionId, type: 'user' }).first()
    );
    expect(payload.content).toContain('finished with status failed');
    expect(payload.content).toContain('Error:');
    expect(payload.content).toContain('You have hit your usage limit.');
    const turnResult = await db('session_messages')
      .where({ agent_id: childId, type: 'turn_result' })
      .first();
    expect(JSON.parse(turnResult.message_json).error_message).toBe(
      'You have hit your usage limit.'
    );
  });

  it('writes a new turn_result when a later turn fails without an intervening success', async () => {
    const childId = await insertSubagent({ ref: 5, name: 'RetryFail', observed: primaryId });
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: childId,
      turn_id: 1,
      type: 'turn_result',
      message_json: JSON.stringify({
        type: 'turn_result',
        status: 'error',
        error_message: 'first failure',
        total_cost_usd: null,
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });
    await db('agents').where({ id: childId }).update({ active_turn_id: 2, status: 'running' });

    await setAgentTurnTerminal(app, { id: childId, active_turn_id: 2 }, userId, 'failed', {
      error_message: 'second failure',
    });

    const results = await db('session_messages')
      .where({ agent_id: childId, type: 'turn_result' })
      .orderBy('id', 'asc');
    expect(results).toHaveLength(2);
    expect(JSON.parse(results[0].message_json).error_message).toBe('first failure');
    expect(JSON.parse(results[1].message_json).error_message).toBe('second failure');
    expect(results[1].turn_id).toBe(2);

    const payload = parseUserPayload(
      await db('session_messages').where({ session_id: sessionId, type: 'user' }).first()
    );
    expect(payload.content).toContain('second failure');
    expect(payload.content).not.toContain('first failure');
  });

  it('recovers the failure error from a persisted turn_result when none is passed', async () => {
    const childId = await insertSubagent({ ref: 4, name: 'Recovered', observed: primaryId });
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: childId,
      turn_id: 1,
      type: 'turn_result',
      message_json: JSON.stringify({
        type: 'turn_result',
        status: 'error',
        error_message: 'Provider 402 Payment Required',
        total_cost_usd: null,
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'failed');

    const payload = parseUserPayload(
      await db('session_messages').where({ session_id: sessionId, type: 'user' }).first()
    );
    expect(payload.content).toContain('Provider 402 Payment Required');
  });

  it('does not notify when the agent has no observer rows', async () => {
    const childId = await insertSubagent({ ref: 4 });
    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');
    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(0);
    expect(handleMessageCreated).not.toHaveBeenCalled();
  });

  it('completes the parent immediately even while a watched child is still running', async () => {
    await insertSubagent({ ref: 2, observed: primaryId });
    await setAgentTurnTerminal(app, { id: primaryId }, userId, 'completed');
    expect((await agentRow(primaryId)).status).toBe('completed');
  });

  it('does not notify when a turn ends as stopped without a manual stop', async () => {
    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await setAgentTurnTerminal(app, { id: childId }, userId, 'stopped');
    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(0);
  });

  it('pings observers when the observed agent is waiting for user input', async () => {
    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: childId,
      turn_id: 1,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: 'Which database?' },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await notifyAgentObservers(app, await agentRow(childId), userId, { awaitingUser: true });

    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(1);
    const payload = parseUserPayload(rows[0]);
    expect(payload.title).toBe('Subagent Helper is waiting for user input');
    expect(payload.content).toContain('is waiting for user input.');
    expect(payload.content).toContain('Which database?');
  });

  it('fans out to a cross-session watcher and the subagent parent alike', async () => {
    // A second session owned by the same user; its primary builder watches this one.
    const watcherSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
      repo_full_name: 'test/hold-repo',
      base_branch: 'main',
      short_id: 'watch1',
      label: 'Orchestrator',
      initial_prompt: 'Orchestrate',
      status: 'stopped',
    });
    const watcherAgentId = await db('agents')
      .where({ session_id: watcherSessionId, is_primary: 1 })
      .first()
      .then((r) => r.id);

    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await insertAgentObserver(db, { agentId: childId, observerAgentId: watcherAgentId });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

    const sameSession = await db('session_messages')
      .where({ session_id: sessionId, type: 'user' })
      .pluck('agent_id');
    const crossSession = await db('session_messages')
      .where({ session_id: watcherSessionId, type: 'user' })
      .first();
    expect(sameSession).toEqual([primaryId]);
    expect(crossSession.agent_id).toBe(watcherAgentId);
    const payload = parseUserPayload(crossSession);
    expect(payload.title).toBe('Subagent Helper finished');
    expect(payload.content).toContain('finished with status completed');
  });

  it('reports cross-session primary-builder turn ends with the session label and path', async () => {
    const watcherSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
      repo_full_name: 'test/hold-repo',
      base_branch: 'main',
      short_id: 'watch2',
      label: 'Orchestrator 2',
      initial_prompt: 'Orchestrate',
      status: 'stopped',
    });
    const watcherAgentId = await db('agents')
      .where({ session_id: watcherSessionId, is_primary: 1 })
      .first()
      .then((r) => r.id);
    await insertAgentObserver(db, { agentId: primaryId, observerAgentId: watcherAgentId });
    await db('sessions').where({ id: sessionId }).update({ label: 'Fix login bug' });

    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: primaryId,
      turn_id: 2,
      type: 'assistant',
      message_json: JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: 'Shipped the fix and pushed.' },
      }),
      agent_sdk: 'claude',
      model: 'sonnet',
    });

    await setAgentTurnTerminal(app, { id: primaryId }, userId, 'completed');

    const row = await db('session_messages')
      .where({ session_id: watcherSessionId, type: 'user' })
      .first();
    const payload = parseUserPayload(row);
    expect(payload.title).toBe('Session "Fix login bug" finished');
    expect(payload.content).toContain(
      `Session "Fix login bug" (#${sessionId}) finished with status completed.`
    );
    expect(payload.content).toContain('/sessions/' + sessionId);
    expect(payload.content).toContain('Shipped the fix and pushed.');
    expect(payload.mcp_sender).toMatchObject({
      kind: 'session',
      session_id: sessionId,
      session_label: 'Fix login bug',
      is_global: false,
      agent_id: primaryId,
    });
  });

  it('skips observers whose session is archived', async () => {
    const watcherSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
      repo_full_name: 'test/hold-repo',
      base_branch: 'main',
      short_id: 'watch3',
      label: 'Archived watcher',
      initial_prompt: 'Orchestrate',
      status: 'stopped',
    });
    const watcherAgentId = await db('agents')
      .where({ session_id: watcherSessionId, is_primary: 1 })
      .first()
      .then((r) => r.id);
    await db('sessions')
      .where({ id: watcherSessionId })
      .update({ archived_at: new Date().toISOString() });

    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await insertAgentObserver(db, { agentId: childId, observerAgentId: watcherAgentId });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

    const rows = await db('session_messages').where({ session_id: watcherSessionId, type: 'user' });
    expect(rows).toHaveLength(0);
  });

  it('consumes notify_on once rows after the first notification', async () => {
    const childId = await insertSubagent({ ref: 2 });
    await insertAgentObserver(db, {
      agentId: childId,
      observerAgentId: primaryId,
      notifyOn: 'once',
    });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');
    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(1);
    const remaining = await db('agent_observers').where({ agent_id: childId });
    expect(remaining).toHaveLength(0);
  });

  it('includes the queued message count in the wake message', async () => {
    const childId = await insertSubagent({ ref: 2, observed: primaryId });
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: userId,
      agent_id: childId,
      kind: 'turn',
      message_json: JSON.stringify({ content: 'follow-up' }),
    });

    await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

    const row = await db('session_messages').where({ session_id: sessionId, type: 'user' }).first();
    expect(parseUserPayload(row).content).toContain('1 queued message');
  });

  it('insertAgentObserver is idempotent per pair and validates notify_on', async () => {
    const childId = await insertSubagent({ ref: 2 });
    const first = await insertAgentObserver(db, { agentId: childId, observerAgentId: primaryId });
    const second = await insertAgentObserver(db, { agentId: childId, observerAgentId: primaryId });
    expect(first).toBe(second);
    const rows = await db('agent_observers').where({ agent_id: childId });
    expect(rows).toHaveLength(1);

    await expect(
      insertAgentObserver(db, { agentId: childId, observerAgentId: primaryId, notifyOn: 'weekly' })
    ).rejects.toThrow('notify_on');
  });

  it('insertAgentObserver rejects a self-watch', async () => {
    await expect(
      insertAgentObserver(db, { agentId: primaryId, observerAgentId: primaryId })
    ).rejects.toThrow('cannot observe itself');
  });

  it('insertAgentObserver rejects a mutual watch (direct 2-cycle)', async () => {
    const watcherSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
      repo_full_name: 'test/hold-repo',
      base_branch: 'main',
      short_id: 'cyclo1',
      label: 'Cycle watcher',
      initial_prompt: 'Watch',
      status: 'stopped',
    });
    const watcherAgentId = await db('agents')
      .where({ session_id: watcherSessionId, is_primary: 1 })
      .first()
      .then((r) => r.id);

    // Session 1's builder is observed by the watcher session's builder ...
    await insertAgentObserver(db, { agentId: primaryId, observerAgentId: watcherAgentId });
    // ... so the reverse watch must be rejected.
    await expect(
      insertAgentObserver(db, { agentId: watcherAgentId, observerAgentId: primaryId })
    ).rejects.toThrow('wake-up loop');
  });

  it('insertAgentObserver rejects a transitive 3-cycle', async () => {
    const repo = await db('repos').where({ full_name: 'test/hold-repo' }).first();
    const primaries = [];
    for (const [shortId, label] of [
      ['cycA1', 'Cycle A'],
      ['cycB1', 'Cycle B'],
      ['cycC1', 'Cycle C'],
    ]) {
      const sessionId = await insertTestSession(db, {
        user_id: userId,
        repo_id: repo.id,
        repo_full_name: 'test/hold-repo',
        base_branch: 'main',
        short_id: shortId,
        label,
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      primaries.push(
        await db('agents')
          .where({ session_id: sessionId, is_primary: 1 })
          .first()
          .then((r) => r.id)
      );
    }
    const [p1, p2, p3] = primaries;
    await insertAgentObserver(db, { agentId: p1, observerAgentId: p2 });
    await insertAgentObserver(db, { agentId: p2, observerAgentId: p3 });
    // p1 → p2 → p3 already exists, so p3 → p1 closes the cycle.
    await expect(insertAgentObserver(db, { agentId: p3, observerAgentId: p1 })).rejects.toThrow(
      'wake-up loop'
    );
  });

  it('fan-out skips a legacy self-observer row instead of looping', async () => {
    await db('agent_observers').insert({
      agent_id: primaryId,
      observer_agent_id: primaryId,
      notify_on: 'turn_end',
    });

    await setAgentTurnTerminal(app, { id: primaryId }, userId, 'completed');

    const rows = await db('session_messages').where({ session_id: sessionId, type: 'user' });
    expect(rows).toHaveLength(0);
  });

  describe('manual stop', () => {
    async function insertWatcher(shortId, observedAgentId) {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
        repo_full_name: 'test/hold-repo',
        base_branch: 'main',
        short_id: shortId,
        label: `Watcher ${shortId}`,
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);
      await insertAgentObserver(db, { agentId: observedAgentId, observerAgentId: watcherAgentId });
      return { watcherSessionId, watcherAgentId };
    }

    const userMessages = (id) => db('session_messages').where({ session_id: id, type: 'user' });

    it('pings the parent and other watchers when a subagent is stopped directly', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const watcher = await insertWatcher('mstop1', childId);

      await app.service('agents').stop({ agent_id: childId }, { user: { id: userId } });

      const parentRows = await userMessages(sessionId);
      expect(parentRows).toHaveLength(1);
      const parentPayload = parseUserPayload(parentRows[0]);
      expect(parentPayload.title).toBe('Subagent Helper was stopped');
      expect(parentPayload.content).toContain(`Subagent #2 "Helper" was stopped.`);
      const watcherRows = await userMessages(watcher.watcherSessionId);
      expect(watcherRows).toHaveLength(1);
      expect(parseUserPayload(watcherRows[0]).content).toContain('was stopped.');
    });

    it('skips ancestors that originated the stop by propagation', async () => {
      const childId = await insertSubagent({ ref: 2, name: 'Child', observed: primaryId });
      const grandId = await insertSubagent({
        ref: 3,
        name: 'Grand',
        parent_agent_id: childId,
        observed: childId,
      });
      const watcher = await insertWatcher('mstop2', childId);
      await db('agent_observers')
        .where({ agent_id: childId, observer_agent_id: primaryId })
        .update({ notify_on: 'once' });

      await app.service('agents').stop({ agent_id: primaryId }, { user: { id: userId } });

      expect(await userMessages(sessionId)).toHaveLength(0);
      const watcherRows = await userMessages(watcher.watcherSessionId);
      expect(watcherRows).toHaveLength(1);
      expect(parseUserPayload(watcherRows[0]).content).toContain(
        'Subagent #2 "Child" was stopped.'
      );
      expect(await db('agents').where({ id: grandId }).first()).toMatchObject({
        status: 'stopped',
      });
      // The originating parent was not delivered, so its once row stays.
      expect(
        await db('agent_observers').where({ agent_id: childId, observer_agent_id: primaryId })
      ).toHaveLength(1);
    });

    it('session stop pings external watchers and not in-session parents', async () => {
      await db('sessions').where({ id: sessionId }).update({ label: 'Fix login bug' });
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const watcher = await insertWatcher('mstop3', primaryId);
      await insertAgentObserver(db, {
        agentId: childId,
        observerAgentId: watcher.watcherAgentId,
      });

      await app.service('sessions').stop(sessionId, { user: { id: userId } });

      expect(await userMessages(sessionId)).toHaveLength(0);
      const watcherRows = await userMessages(watcher.watcherSessionId);
      expect(watcherRows).toHaveLength(2);
      const titles = watcherRows.map((row) => parseUserPayload(row).title).sort();
      expect(titles).toEqual([
        'Session "Fix login bug" was stopped',
        'Subagent Helper was stopped',
      ]);
    });

    it('does not ping when the agent is already stopped', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId, status: 'stopped' });
      await app.service('agents').stop({ agent_id: childId }, { user: { id: userId } });
      expect(await userMessages(sessionId)).toHaveLength(0);
    });
  });

  describe('user message pings', () => {
    async function insertWatcher(shortId, observedAgentId, { notifyOn } = {}) {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
        repo_full_name: 'test/hold-repo',
        base_branch: 'main',
        short_id: shortId,
        label: `Watcher ${shortId}`,
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);
      await insertAgentObserver(db, {
        agentId: observedAgentId,
        observerAgentId: watcherAgentId,
        ...(notifyOn ? { notifyOn } : {}),
      });
      return { watcherSessionId, watcherAgentId };
    }

    async function postUserMessage(agentId, payload) {
      const agent = await agentRow(agentId);
      return app.service('messages').create(
        {
          session_id: agent.session_id,
          type: 'user',
          message_json: JSON.stringify(payload),
          agent_id: agent.id,
          agent_sdk: agent.agent_sdk,
          model: agent.model,
        },
        { user: { id: userId } }
      );
    }

    it('pings watchers with the user as the source and the message text', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      await postUserMessage(childId, {
        type: 'user',
        message: { role: 'user', content: 'Please rename the button' },
      });

      const pings = await db('session_messages').where({
        session_id: sessionId,
        type: 'user',
        agent_id: primaryId,
      });
      expect(pings).toHaveLength(1);
      const payload = parseUserPayload(pings[0]);
      expect(payload.title).toBe('Subagent Helper received a user message');
      expect(payload.content).toContain('from the user.');
      expect(payload.content).toContain('Please rename the button');
    });

    it('names an MCP sender and does not ping that sender', async () => {
      await db('sessions').where({ id: sessionId }).update({ label: 'Fix login bug' });
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const watcher = await insertWatcher('umsg1', childId);
      await postUserMessage(childId, {
        type: 'user',
        source: 'mcp',
        subtype: 'mcp',
        content: 'Keep going',
        mcp_sender: {
          kind: 'session',
          session_id: sessionId,
          session_label: 'Fix login bug',
          agent_id: primaryId,
          agent_name: 'Builder',
        },
      });

      const parentPings = await db('session_messages').where({
        session_id: sessionId,
        type: 'user',
        agent_id: primaryId,
      });
      expect(parentPings).toHaveLength(0);
      const watcherRows = await db('session_messages').where({
        session_id: watcher.watcherSessionId,
        type: 'user',
      });
      expect(watcherRows).toHaveLength(1);
      const payload = parseUserPayload(watcherRows[0]);
      expect(payload.content).toContain(
        'from Agent "Builder" in session "Fix login bug" (#' + sessionId + ').'
      );
      expect(payload.content).toContain('Keep going');
    });

    it('does not consume a once subscription', async () => {
      const childId = await insertSubagent({ ref: 2 });
      await insertAgentObserver(db, {
        agentId: childId,
        observerAgentId: primaryId,
        notifyOn: 'once',
      });
      await postUserMessage(childId, {
        type: 'user',
        message: { role: 'user', content: 'A steer' },
      });
      expect(await db('agent_observers').where({ agent_id: childId })).toHaveLength(1);
    });

    it('does not announce observer wake-ups as another user message', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const watcher = await insertWatcher('umsg2', primaryId);
      await setAgentTurnTerminal(app, { id: childId }, userId, 'completed');

      const parentRows = await db('session_messages').where({
        session_id: sessionId,
        type: 'user',
        agent_id: primaryId,
      });
      expect(parentRows).toHaveLength(1);
      expect(parseUserPayload(parentRows[0]).title).toBe('Subagent Helper finished');
      const watcherRows = await db('session_messages').where({
        session_id: watcher.watcherSessionId,
        type: 'user',
      });
      expect(watcherRows).toHaveLength(0);
    });

    it('names a loop as the source', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      await postUserMessage(childId, {
        type: 'user',
        source: 'loop',
        subtype: 'loop',
        content: 'Run the daily check',
      });
      const ping = await db('session_messages')
        .where({ session_id: sessionId, type: 'user', agent_id: primaryId })
        .first();
      expect(parseUserPayload(ping).content).toContain('from a loop.');
      expect(parseUserPayload(ping).content).toContain('Run the daily check');
    });
  });

  describe('StartReview / ContinueReview notify_parent', () => {
    async function insertWatcher(shortId) {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
        repo_full_name: 'test/hold-repo',
        base_branch: 'main',
        short_id: shortId,
        label: `Watcher ${shortId}`,
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);
      return { watcherSessionId, watcherAgentId };
    }

    async function enableReview() {
      registerReviewAgentTurn(app);
      const configId = await insertTestAgentConfig(db, userId, { apiKey: 'sk-ant-test' });
      await db('users')
        .where({ id: userId })
        .update({
          reviewer_default_config_id: configId,
          reviewer_default_model: JSON.stringify({ model: 'sonnet', model_params: null }),
        });
      await db('sessions').where({ id: sessionId }).update({ session_path: '/tmp/hold-wt' });
    }

    function parentUserPings() {
      return db('session_messages').where({
        session_id: sessionId,
        type: 'user',
        agent_id: primaryId,
      });
    }

    it('StartReview does not ping the calling parent and does ping another watcher', async () => {
      await enableReview();
      const watcher = await insertWatcher('revw1');
      const messages = app.service('messages');
      const realCreate = messages.create.bind(messages);
      messages.create = async (data, params) => {
        const agent = data?.agent_id
          ? await db('agents').where({ id: data.agent_id }).first()
          : null;
        if (agent?.agent_type === 'reviewer' && data.type === 'user') {
          await insertAgentObserver(db, {
            agentId: agent.id,
            observerAgentId: watcher.watcherAgentId,
          });
        }
        return realCreate(data, params);
      };

      await app.service('agents').startReview(
        {
          session_id: sessionId,
          notify_parent: true,
          observer_agent_id: primaryId,
          caller_agent_id: primaryId,
        },
        { provider: 'rest', user: { id: userId } }
      );

      expect(await parentUserPings()).toHaveLength(0);
      const watcherRows = await db('session_messages').where({
        session_id: watcher.watcherSessionId,
        type: 'user',
      });
      expect(watcherRows).toHaveLength(1);
      const payload = parseUserPayload(watcherRows[0]);
      expect(payload.title).toBe('Reviewer received a user message');
      expect(payload.content).toContain('from Baguette (Start review).');
    });

    it('ContinueReview skips a leftover parent watch and still pings another watcher', async () => {
      await enableReview();
      await app.service('agents').startReview(
        {
          session_id: sessionId,
          notify_parent: true,
          observer_agent_id: primaryId,
          caller_agent_id: primaryId,
        },
        { provider: 'rest', user: { id: userId } }
      );
      expect(await parentUserPings()).toHaveLength(0);

      const reviewer = await db('agents')
        .where({ session_id: sessionId, agent_type: 'reviewer' })
        .first();
      await db('agents').where({ id: reviewer.id }).update({ status: 'stopped' });
      const watcher = await insertWatcher('revw2');
      await insertAgentObserver(db, {
        agentId: reviewer.id,
        observerAgentId: watcher.watcherAgentId,
      });

      await app
        .service('agents')
        .continueReview(
          { session_id: sessionId, caller_agent_id: primaryId },
          { provider: 'rest', user: { id: userId } }
        );

      expect(await parentUserPings()).toHaveLength(0);
      const watcherRows = await db('session_messages').where({
        session_id: watcher.watcherSessionId,
        type: 'user',
      });
      expect(watcherRows).toHaveLength(1);
      expect(parseUserPayload(watcherRows[0]).content).toContain(
        'from Baguette (Review latest changes).'
      );
    });
  });

  describe('partial fan-out failures', () => {
    /** Create an independent watcher session observing `observedAgentId`. */
    async function insertWatcher(shortId, observedAgentId, { notifyOn } = {}) {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        repo_id: (await db('repos').where({ full_name: 'test/hold-repo' }).first()).id,
        repo_full_name: 'test/hold-repo',
        base_branch: 'main',
        short_id: shortId,
        label: `Watcher ${shortId}`,
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);
      const rowId = await insertAgentObserver(db, {
        agentId: observedAgentId,
        observerAgentId: watcherAgentId,
        ...(notifyOn ? { notifyOn } : {}),
      });
      return { watcherSessionId, watcherAgentId, rowId };
    }

    function failDeliveryFor(sessionIds) {
      const failing = new Set(sessionIds);
      const messagesService = app.service('messages');
      const realCreate = messagesService.create.bind(messagesService);
      messagesService.create = (data, params) => {
        if (failing.has(data.session_id)) {
          return Promise.reject(new Error('delivery boom'));
        }
        return realCreate(data, params);
      };
      return () => {
        messagesService.create = realCreate;
      };
    }

    it('a failing observer does not abort fan-out to the others', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const failing = await insertWatcher('wfail1', childId);
      const healthy = await insertWatcher('wok01', childId);
      const restore = failDeliveryFor([failing.watcherSessionId]);

      await expect(
        notifyAgentObservers(app, await agentRow(childId), userId, { status: 'completed' })
      ).resolves.toBeUndefined();
      restore();

      const healthyRows = await db('session_messages').where({
        session_id: healthy.watcherSessionId,
        type: 'user',
      });
      expect(healthyRows).toHaveLength(1);
      const failingRows = await db('session_messages').where({
        session_id: failing.watcherSessionId,
        type: 'user',
      });
      expect(failingRows).toHaveLength(0);
    });

    it('once rows are consumed only when delivered — failed delivery retries', async () => {
      const childId = await insertSubagent({ ref: 2, observed: primaryId });
      const failing = await insertWatcher('wfail2', childId, { notifyOn: 'once' });
      const healthy = await insertWatcher('wok02', childId, { notifyOn: 'once' });
      const restore = failDeliveryFor([failing.watcherSessionId]);

      await notifyAgentObservers(app, await agentRow(childId), userId, { status: 'completed' });
      restore();

      // Delivered watcher: got the ping and its once row is consumed.
      expect(
        await db('session_messages').where({ session_id: healthy.watcherSessionId, type: 'user' })
      ).toHaveLength(1);
      expect(await db('agent_observers').where({ id: healthy.rowId })).toHaveLength(0);
      // Failed watcher: no ping, once row survives for a retry.
      expect(
        await db('session_messages').where({ session_id: failing.watcherSessionId, type: 'user' })
      ).toHaveLength(0);
      expect(await db('agent_observers').where({ id: failing.rowId })).toHaveLength(1);

      // Retry delivers the failed watcher exactly once — the healthy watcher is not pinged again.
      await notifyAgentObservers(app, await agentRow(childId), userId, { status: 'completed' });
      expect(
        await db('session_messages').where({ session_id: failing.watcherSessionId, type: 'user' })
      ).toHaveLength(1);
      expect(await db('agent_observers').where({ id: failing.rowId })).toHaveLength(0);
      expect(
        await db('session_messages').where({ session_id: healthy.watcherSessionId, type: 'user' })
      ).toHaveLength(1);
    });

    it('posts the last assistant message to notify_parent_agent on the turn user message', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'npar01',
        label: 'Orchestrator',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      await db('session_messages').insert([
        {
          session_id: sessionId,
          agent_id: primaryId,
          turn_id: 1,
          type: 'user',
          notify_parent_agent_id: watcherAgentId,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'do the thing' },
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
            message: { role: 'assistant', content: 'Did the thing.' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
      ]);
      await db('agents').where({ id: primaryId }).update({ active_turn_id: 1, status: 'running' });

      await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, userId, 'completed');

      const rows = await db('session_messages').where({
        session_id: watcherSessionId,
        type: 'user',
      });
      expect(rows).toHaveLength(1);
      expect(parseUserPayload(rows[0]).content).toContain('Did the thing.');
      const stamped = await db('session_messages')
        .where({ session_id: sessionId, type: 'user', turn_id: 1 })
        .first();
      expect(stamped.notify_parent_agent_id).toBe(watcherAgentId);
      expect(Boolean(stamped.notify_parent_delivered)).toBe(true);

      // A subsequent manual stop while idle must not re-deliver the consumed stamp.
      await notifyAgentStopped(app, await agentRow(primaryId), userId);
      const rowsAfterStop = await db('session_messages').where({
        session_id: watcherSessionId,
        type: 'user',
      });
      expect(rowsAfterStop).toHaveLength(1);
    });

    it('propagates per-turn notify_parent_agent_id when a subagent completes and wakes its parent', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'nprop1',
        label: 'Global Orchestrator',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      // Turn 1 on primary builder was started by the global agent with per-turn notify_parent.
      await db('session_messages').insert([
        {
          session_id: sessionId,
          agent_id: primaryId,
          turn_id: 1,
          type: 'user',
          notify_parent_agent_id: watcherAgentId,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'Investigate via subagent' },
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
            message: { role: 'assistant', content: 'Spawned Helper subagent.' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
      ]);
      await db('agents')
        .where({ id: primaryId })
        .update({ active_turn_id: 1, current_turn_id: 1, status: 'running' });

      // Subagent spawned during turn 1 with notify_parent: true.
      const subId = await insertSubagent({
        ref: 2,
        name: 'Helper',
        parent_agent_id: primaryId,
        parent_turn_id: 1,
        observed: primaryId,
      });

      // Builder finishes turn 1 -> global agent receives turn 1's message.
      await setAgentTurnTerminal(app, { id: primaryId, active_turn_id: 1 }, userId, 'completed');
      let globalRows = await db('session_messages')
        .where({ session_id: watcherSessionId, type: 'user' })
        .orderBy('id', 'asc');
      expect(globalRows).toHaveLength(1);
      expect(parseUserPayload(globalRows[0]).content).toContain('Spawned Helper subagent.');

      // Subagent finishes -> wakes builder; wake-up message inherits notify_parent_agent_id.
      await db('agents')
        .where({ id: subId })
        .update({ active_turn_id: 1, current_turn_id: 1, status: 'running' });
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: subId,
        turn_id: 1,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: 'Found root cause in auth.js.' },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });
      await setAgentTurnTerminal(app, { id: subId, active_turn_id: 1 }, userId, 'completed');

      const wakeRow = await db('session_messages')
        .where({ session_id: sessionId, agent_id: primaryId, type: 'user' })
        .orderBy('id', 'desc')
        .first();
      expect(wakeRow.notify_parent_agent_id).toBe(watcherAgentId);
      expect(Boolean(wakeRow.notify_parent_delivered)).toBe(false);

      // Builder finishes its wake-up turn -> global agent is notified with builder's final answer.
      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: wakeRow.turn_id,
        type: 'assistant',
        message_json: JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: 'Fixed auth.js based on Helper findings.' },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });
      await setAgentTurnTerminal(
        app,
        { id: primaryId, active_turn_id: wakeRow.turn_id },
        userId,
        'completed'
      );

      globalRows = await db('session_messages')
        .where({ session_id: watcherSessionId, type: 'user' })
        .orderBy('id', 'asc');
      expect(globalRows).toHaveLength(2);
      expect(parseUserPayload(globalRows[1]).content).toContain(
        'Fixed auth.js based on Helper findings.'
      );
    });

    it('skips propagation when the watcher already has a persistent observer row on the parent', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'nprop2',
        label: 'Persistent Global',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      await insertAgentObserver(db, { agentId: primaryId, observerAgentId: watcherAgentId });

      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'user',
        notify_parent_agent_id: watcherAgentId,
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Work' },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });

      const subId = await insertSubagent({
        ref: 2,
        name: 'Helper',
        parent_agent_id: primaryId,
        parent_turn_id: 1,
        observed: primaryId,
      });
      await db('agents').where({ id: subId }).update({ active_turn_id: 1, status: 'running' });
      await setAgentTurnTerminal(app, { id: subId, active_turn_id: 1 }, userId, 'completed');

      const wakeRow = await db('session_messages')
        .where({ session_id: sessionId, agent_id: primaryId, type: 'user' })
        .orderBy('id', 'desc')
        .first();
      expect(wakeRow.notify_parent_agent_id).toBeNull();
    });

    it('still wakes the parent when the originating turn watcher session was archived', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'nprop3',
        label: 'Archived Global',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 1,
        type: 'user',
        notify_parent_agent_id: watcherAgentId,
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Work' },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });

      const subId = await insertSubagent({
        ref: 2,
        name: 'Helper',
        parent_agent_id: primaryId,
        parent_turn_id: 1,
        observed: primaryId,
      });

      await db('sessions')
        .where({ id: watcherSessionId })
        .update({ archived_at: new Date().toISOString() });

      await db('agents').where({ id: subId }).update({ active_turn_id: 1, status: 'running' });
      await setAgentTurnTerminal(app, { id: subId, active_turn_id: 1 }, userId, 'completed');

      const wakeRow = await db('session_messages')
        .where({ session_id: sessionId, agent_id: primaryId, type: 'user' })
        .orderBy('id', 'desc')
        .first();
      expect(wakeRow).toBeTruthy();
      expect(wakeRow.notify_parent_agent_id).toBeNull();
    });

    it('startSubagent records parent_turn_id from the parent agent active_turn_id', async () => {
      const configId = await insertTestAgentConfig(db, userId, { sdk: 'claude' });
      await db('agents').where({ id: primaryId }).update({
        active_turn_id: 3,
        current_turn_id: 3,
        status: 'running',
        agent_config_id: configId,
        model: 'sonnet',
      });

      const result = await app.service('agents').startSubagent(
        {
          session_id: sessionId,
          name: 'SubWithTurn',
          initial_prompt: 'Do work',
          parent_agent_id: primaryId,
          notify_parent: true,
          wait_for_completion: false,
        },
        { user: { id: userId } }
      );

      const subRow = await agentRow(result.agent_id);
      expect(subRow.parent_agent_id).toBe(primaryId);
      expect(subRow.parent_turn_id).toBe(3);
      const initMsg = await db('session_messages')
        .where({ session_id: sessionId, agent_id: result.agent_id, type: 'user' })
        .first();
      expect(initMsg.parent_turn_id).toBe(3);
    });

    it('uses follow-up message parent_turn_id over initial subagent parent_turn_id', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'nprop4',
        label: 'Followup Global',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      // Turn 1 on builder had no watcher; turn 2 had watcherAgentId.
      await db('session_messages').insert([
        {
          session_id: sessionId,
          agent_id: primaryId,
          turn_id: 1,
          type: 'user',
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'Initial local prompt' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
        {
          session_id: sessionId,
          agent_id: primaryId,
          turn_id: 2,
          type: 'user',
          notify_parent_agent_id: watcherAgentId,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'Follow up from global' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
      ]);

      // Subagent was spawned in turn 1, then received a follow-up from turn 2.
      const subId = await insertSubagent({
        ref: 2,
        name: 'Helper',
        parent_agent_id: primaryId,
        parent_turn_id: 1,
        observed: primaryId,
      });
      await db('session_messages').insert([
        {
          session_id: sessionId,
          agent_id: subId,
          turn_id: 2,
          type: 'user',
          parent_turn_id: 2,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'Also check Y' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
        {
          session_id: sessionId,
          agent_id: subId,
          turn_id: 2,
          type: 'assistant',
          message_json: JSON.stringify({
            type: 'assistant',
            message: { role: 'assistant', content: 'Checked Y.' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
      ]);
      await db('agents').where({ id: subId }).update({ active_turn_id: 2, status: 'running' });

      await setAgentTurnTerminal(app, { id: subId, active_turn_id: 2 }, userId, 'completed');

      const wakeRow = await db('session_messages')
        .where({ session_id: sessionId, agent_id: primaryId, type: 'user' })
        .orderBy('id', 'desc')
        .first();
      expect(wakeRow.notify_parent_agent_id).toBe(watcherAgentId);
    });

    it('propagates parent_turn_id watcher via notifyMessageParentAgents on one-shot subagent follow-ups', async () => {
      const watcherSessionId = await insertTestSession(db, {
        user_id: userId,
        is_global: true,
        repo_full_name: '',
        base_branch: '',
        short_id: 'nprop5',
        label: 'OneShot Followup Global',
        initial_prompt: 'Watch',
        status: 'stopped',
      });
      const watcherAgentId = await db('agents')
        .where({ session_id: watcherSessionId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      await db('session_messages').insert({
        session_id: sessionId,
        agent_id: primaryId,
        turn_id: 2,
        type: 'user',
        notify_parent_agent_id: watcherAgentId,
        message_json: JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'Follow up from global' },
        }),
        agent_sdk: 'claude',
        model: 'sonnet',
      });

      // Subagent without agent_observers; builder sent follow-up with notify_parent: true.
      const subId = await insertSubagent({
        ref: 2,
        name: 'Helper',
        parent_agent_id: primaryId,
        parent_turn_id: 1,
      });
      await db('session_messages').insert([
        {
          session_id: sessionId,
          agent_id: subId,
          turn_id: 2,
          type: 'user',
          notify_parent_agent_id: primaryId,
          parent_turn_id: 2,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'One-shot follow-up' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
        {
          session_id: sessionId,
          agent_id: subId,
          turn_id: 2,
          type: 'assistant',
          message_json: JSON.stringify({
            type: 'assistant',
            message: { role: 'assistant', content: 'One-shot done.' },
          }),
          agent_sdk: 'claude',
          model: 'sonnet',
        },
      ]);
      await db('agents').where({ id: subId }).update({ active_turn_id: 2, status: 'running' });

      await setAgentTurnTerminal(app, { id: subId, active_turn_id: 2 }, userId, 'completed');

      const wakeRow = await db('session_messages')
        .where({ session_id: sessionId, agent_id: primaryId, type: 'user' })
        .orderBy('id', 'desc')
        .first();
      expect(wakeRow.notify_parent_agent_id).toBe(watcherAgentId);
    });
  });
});
