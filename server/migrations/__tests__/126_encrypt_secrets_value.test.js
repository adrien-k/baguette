import { describe, it, expect, afterEach } from 'vitest';
import knex from 'knex';
import { up, down } from '../126_encrypt_secrets_value.js';
import { decrypt } from '../../lib/encrypt.js';

describe('126_encrypt_secrets_value migration', () => {
  let db;

  afterEach(async () => {
    if (db) await db.destroy();
    db = null;
  });

  it('encrypts secrets.value into value_encrypted, drops value, and reverses on down', async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    await db.schema.createTable('secrets', (t) => {
      t.increments('id').primary();
      t.string('key').notNullable();
      t.text('value').notNullable();
      t.integer('user_id').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });

    await db('secrets').insert([
      { key: 'API_KEY', value: 'supersecret', user_id: null },
      { key: 'EMPTY_KEY', value: '', user_id: 1 },
    ]);

    await up(db);

    expect(await db.schema.hasColumn('secrets', 'value')).toBe(false);
    expect(await db.schema.hasColumn('secrets', 'value_encrypted')).toBe(true);

    const apiRow = await db('secrets').where({ key: 'API_KEY' }).first();
    expect(apiRow.value_encrypted).toBeTruthy();
    expect(apiRow.value_encrypted).not.toBe('supersecret');
    expect(decrypt(apiRow.value_encrypted)).toBe('supersecret');

    const emptyRow = await db('secrets').where({ key: 'EMPTY_KEY' }).first();
    expect(emptyRow.value_encrypted).toBeNull();

    // Idempotent second up() call should be a no-op.
    await up(db);
    expect(await db.schema.hasColumn('secrets', 'value_encrypted')).toBe(true);

    await down(db);

    expect(await db.schema.hasColumn('secrets', 'value')).toBe(true);
    expect(await db.schema.hasColumn('secrets', 'value_encrypted')).toBe(false);

    const restoredApi = await db('secrets').where({ key: 'API_KEY' }).first();
    expect(restoredApi.value).toBe('supersecret');

    const restoredEmpty = await db('secrets').where({ key: 'EMPTY_KEY' }).first();
    expect(restoredEmpty.value).toBe('');
  });
});
