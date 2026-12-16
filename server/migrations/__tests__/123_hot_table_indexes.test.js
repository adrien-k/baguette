import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';
import { up, down } from '../123_hot_table_indexes.js';

describe('123_hot_table_indexes', () => {
  const db = createTestDb();

  beforeEach(async () => {
    await up(db);
  });

  afterEach(async () => {
    await up(db);
  });

  async function explainPlan(sql) {
    const rows = await db.raw(`EXPLAIN QUERY PLAN ${sql}`);
    return rows.map((r) => r.detail).join('\n');
  }

  it('creates all 5 hot-table indexes and SQLite uses them in query plans', async () => {
    expect(
      await explainPlan(
        'SELECT agent_id, SUM(cost_usd) FROM usage WHERE session_id = 1 AND agent_id IS NOT NULL GROUP BY agent_id'
      )
    ).toContain('usage_session_agent_idx');

    expect(
      await explainPlan(
        "SELECT SUM(cost_usd) FROM usage WHERE user_id = 1 AND created_at >= '2026-01-01'"
      )
    ).toContain('usage_user_created_at_idx');

    expect(
      await explainPlan(
        "SELECT * FROM queued_messages WHERE session_id = 1 AND kind = 'prompt' ORDER BY send_at"
      )
    ).toContain('queued_messages_session_kind_send_at_idx');

    expect(
      await explainPlan('SELECT * FROM sessions WHERE repo_id = 1 AND archived_at IS NULL')
    ).toContain('sessions_repo_archived_idx');

    expect(
      await explainPlan(
        'SELECT * FROM sessions WHERE user_id = 1 AND archived_at IS NULL ORDER BY last_activity_at DESC'
      )
    ).toContain('sessions_user_archived_activity_idx');
  });

  it('drops all 5 indexes cleanly in down()', async () => {
    await down(db);
    const indexes = await db('sqlite_master')
      .where({ type: 'index' })
      .whereIn('name', [
        'usage_session_agent_idx',
        'usage_user_created_at_idx',
        'queued_messages_session_kind_send_at_idx',
        'sessions_repo_archived_idx',
        'sessions_user_archived_activity_idx',
      ])
      .pluck('name');
    expect(indexes).toEqual([]);
  });
});
