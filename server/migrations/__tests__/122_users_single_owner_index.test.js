import { describe, it, expect, afterEach } from 'vitest';
import knex from 'knex';
import { up, down } from '../122_users_single_owner_index.js';

describe('122_users_single_owner_index migration', () => {
  let db;

  afterEach(async () => {
    if (db) await db.destroy();
    db = null;
  });

  it('enforces at most one owner = 1 row in users while allowing multiple owner = 0 rows', async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.string('username').notNullable();
      t.integer('owner').notNullable().defaultTo(0);
    });

    await up(db);

    await db('users').insert({ username: 'owner-user', owner: 1 });
    await db('users').insert({ username: 'member-1', owner: 0 });
    await db('users').insert({ username: 'member-2', owner: 0 });

    await expect(db('users').insert({ username: 'second-owner', owner: 1 })).rejects.toThrow();

    await down(db);

    await expect(db('users').insert({ username: 'second-owner', owner: 1 })).resolves.toBeTruthy();
  });
});
