import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { evaluateSpendBudgets, formatBudgetExceededMessage } from '../spend-budget.js';
import { emitBudgetAlertsAfterUsage, resetBudgetAlertDedupe } from '../turn-usage.js';

const db = createTestDb();

describe('evaluateSpendBudgets', () => {
  let userId;
  let sessionId;
  let loopId;

  beforeEach(async () => {
    resetBudgetAlertDedupe();
    const [id] = await db('users').insert({
      github_id: 'gh-budget',
      username: 'budget-user',
      daily_budget_usd: 10,
      monthly_budget_usd: 30,
      budget_alert_pct: 80,
    });
    userId = id;
    const [createdLoopId] = await db('loops').insert({
      user_id: userId,
      repo_full_name: 'acme/app',
      name: 'Hourly',
      base_branch: 'main',
      prompt: 'go',
      schedule_type: 'interval',
      interval_minutes: 60,
      max_budget_usd: 8,
      budget_period: 'daily',
    });
    loopId = createdLoopId;
    sessionId = await insertTestSession(db, {
      user_id: userId,
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'go',
      loop_id: loopId,
      max_budget_usd: 6,
      short_id: 'bdg001',
    });
  });

  it('scopes session, loop, and user windows from usage.cost_usd', async () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    await db('usage').insert([
      {
        session_id: sessionId,
        user_id: userId,
        repo_full_name: 'acme/app',
        cost_usd: 4,
        created_at: '2026-06-15T01:00:00.000Z',
      },
      {
        session_id: sessionId,
        user_id: userId,
        repo_full_name: 'acme/app',
        cost_usd: 3,
        created_at: '2026-06-01T00:00:00.000Z',
      },
      {
        session_id: sessionId,
        user_id: userId,
        repo_full_name: 'acme/app',
        cost_usd: 9,
        created_at: '2026-05-20T00:00:00.000Z',
      },
    ]);

    const snapshot = await evaluateSpendBudgets(db, { userId, sessionId, loopId, now });

    expect(snapshot.session_spent_usd).toBe(16);
    expect(snapshot.session_limit_usd).toBe(6);
    expect(snapshot.loop_spent_usd).toBe(4);
    expect(snapshot.loop_limit_usd).toBe(8);
    expect(snapshot.user_daily_spent_usd).toBe(4);
    expect(snapshot.user_daily_limit_usd).toBe(10);
    expect(snapshot.user_monthly_spent_usd).toBe(7);
    expect(snapshot.user_monthly_limit_usd).toBe(30);
    expect(snapshot.exceeded).toBe(true);
    expect(snapshot.exceeded_scopes.map((scope) => scope.scope)).toEqual(['session']);
    expect(snapshot.warnings).toEqual([]);
    expect(formatBudgetExceededMessage(snapshot)).toMatch(
      /Session budget reached \$16\.00 of \$6\.00/
    );
    expect(formatBudgetExceededMessage(snapshot)).toMatch(/code|Budget exceeded/);
  });

  it('uses total loop spend when budget_period is total', async () => {
    await db('loops').where({ id: loopId }).update({ budget_period: 'total', max_budget_usd: 100 });
    const now = new Date('2026-06-15T12:00:00.000Z');
    await db('usage').insert({
      session_id: sessionId,
      user_id: userId,
      repo_full_name: 'acme/app',
      cost_usd: 2,
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const snapshot = await evaluateSpendBudgets(db, { userId, sessionId, loopId, now });
    expect(snapshot.loop_spent_usd).toBe(2);
    expect(snapshot.user_daily_spent_usd).toBe(0);
  });
});

describe('emitBudgetAlertsAfterUsage', () => {
  let userId;
  let sessionId;
  let emitted;
  let app;

  beforeEach(async () => {
    resetBudgetAlertDedupe();
    emitted = [];
    const [id] = await db('users').insert({
      github_id: `gh-alert-${Date.now()}`,
      username: `alert-${Date.now()}`,
      daily_budget_usd: 10,
      budget_alert_pct: 80,
    });
    userId = id;
    sessionId = await insertTestSession(db, {
      user_id: userId,
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'go',
      max_budget_usd: 10,
      short_id: `al${String(id).slice(-4)}`,
    });
    const sessions = {
      emit: (event, payload) => emitted.push({ event, payload }),
    };
    app = {
      get: (key) => (key === 'db' ? db : undefined),
      service: (name) => (name === 'sessions' ? sessions : null),
    };
  });

  it('emits a warning at the alert percent and exceeded at 100%, and skips no-cost repeats', async () => {
    const now = new Date().toISOString();
    await db('usage').insert({
      session_id: sessionId,
      user_id: userId,
      repo_full_name: 'acme/app',
      cost_usd: 8.5,
      created_at: now,
    });
    const session = await db('sessions').where({ id: sessionId }).first();

    const warning = await emitBudgetAlertsAfterUsage(app, { session, costUsd: 1 });
    expect(warning.level).toBe('warning');
    expect(warning.code).toBe('budget_warning');
    expect(warning.session_id).toBe(sessionId);
    expect(warning.budget_alert_pct).toBe(80);
    expect(warning.scopes.map((scope) => scope.scope)).toEqual(
      expect.arrayContaining(['session', 'user_daily'])
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event).toBe('budget:alert');
    expect(emitted[0].payload.session_spent_usd).toBeCloseTo(8.5);
    expect(emitted[0].payload.session_limit_usd).toBe(10);

    const repeat = await emitBudgetAlertsAfterUsage(app, { session, costUsd: 0 });
    expect(repeat).toBeNull();
    expect(emitted).toHaveLength(1);

    await db('usage').insert({
      session_id: sessionId,
      user_id: userId,
      repo_full_name: 'acme/app',
      cost_usd: 2,
      created_at: now,
    });
    const exceeded = await emitBudgetAlertsAfterUsage(app, { session, costUsd: 2 });
    expect(exceeded.level).toBe('exceeded');
    expect(exceeded.code).toBe('budget_exceeded');
    expect(emitted).toHaveLength(2);
    expect(emitted[1].payload.level).toBe('exceeded');
  });
});
