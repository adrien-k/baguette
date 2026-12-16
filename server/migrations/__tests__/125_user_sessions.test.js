import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createMigratedTestDb } from '../../test-utils/db.js';
import { up, down } from '../125_user_sessions.js';

describe('125_user_sessions', () => {
  let db;

  beforeEach(async () => {
    db = await createMigratedTestDb();
    await up(db);
  });

  afterEach(async () => {
    await db?.destroy();
  });

  it('creates user_sessions table with expected columns, FK cascade, and index', async () => {
    expect(await db.schema.hasTable('user_sessions')).toBe(true);
    const columns = await db('user_sessions').columnInfo();
    expect(Object.keys(columns)).toEqual(
      expect.arrayContaining(['id', 'user_id', 'created_at', 'expires_at', 'revoked_at'])
    );
    expect(columns.revoked_at.nullable).toBe(true);

    const indexes = await db('sqlite_master').where({ type: 'index', tbl_name: 'user_sessions' });
    expect(indexes.map((i) => i.name)).toContain('user_sessions_user_revoked_idx');

    const [userId] = await db('users').insert({
      github_id: null,
      username: 'sess-owner',
      status: 'approved',
    });
    await db('user_sessions').insert({
      id: 'sess-fk-test',
      user_id: userId,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      revoked_at: null,
    });
    await db('users').where({ id: userId }).delete();
    expect(await db('user_sessions').where({ id: 'sess-fk-test' }).first()).toBeUndefined();
  });

  it('drops user_sessions cleanly in down()', async () => {
    await down(db);
    expect(await db.schema.hasTable('user_sessions')).toBe(false);
  });
});
