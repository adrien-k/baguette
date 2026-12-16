/**
 * Migration 121: adds `telegram_user_id` column to `user_telegram_settings`.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import Knex from 'knex';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let db;

beforeEach(async () => {
  db = Knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory },
  });
  await db.migrate.latest();
});

afterEach(() => db.destroy());

const columns = async (table) =>
  (await db.raw('select name from pragma_table_info(?)', [table])).map((c) => c.name);

describe('121: telegram_user_id on user_telegram_settings', () => {
  it('adds telegram_user_id on up and drops it cleanly on down', async () => {
    expect(await columns('user_telegram_settings')).toContain('telegram_user_id');

    const [userId] = await db('users').insert({ github_id: 1, username: 'u', status: 'approved' });
    await db('user_telegram_settings').insert({
      user_id: userId,
      telegram_username: 'u_tg',
      telegram_user_id: '123456',
    });
    const row = await db('user_telegram_settings').where({ user_id: userId }).first();
    expect(row.telegram_user_id).toBe('123456');

    await db.migrate.down({ name: '121_telegram_user_id.js' });
    expect(await columns('user_telegram_settings')).not.toContain('telegram_user_id');

    await db.migrate.latest();
    expect(await columns('user_telegram_settings')).toContain('telegram_user_id');
  });
});
