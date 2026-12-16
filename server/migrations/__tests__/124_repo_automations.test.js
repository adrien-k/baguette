import { describe, it, expect, afterEach } from 'vitest';
import knex from 'knex';
import { up, down } from '../124_repo_automations.js';

describe('124_repo_automations migration', () => {
  let db;

  afterEach(async () => {
    if (db) await db.destroy();
    db = null;
  });

  it('adds automation columns to repos/sessions, creates github_webhook_deliveries, and rolls back cleanly', async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    await db.schema.createTable('repos', (t) => {
      t.increments('id').primary();
      t.text('full_name').notNullable();
    });
    await db.schema.createTable('sessions', (t) => {
      t.increments('id').primary();
      t.text('repo_full_name').notNullable();
    });

    await db('repos').insert({ full_name: 'acme/app' });
    await db('sessions').insert({ repo_full_name: 'acme/app' });

    await up(db);

    const repo = await db('repos').first();
    expect(repo.auto_archive_on_merge).toBe(0);
    expect(repo.auto_fix_ci).toBe(0);
    expect(repo.max_auto_ci_retries).toBe(2);
    expect(repo.auto_review_on_push).toBe(0);
    expect(repo.issue_trigger_label).toBeNull();

    const session = await db('sessions').first();
    expect(session.auto_ci_retry_count).toBe(0);

    expect(await db.schema.hasTable('github_webhook_deliveries')).toBe(true);
    await db('github_webhook_deliveries').insert({
      delivery_id: 'del-1',
      event: 'pull_request',
      received_at: new Date().toISOString(),
    });
    const del = await db('github_webhook_deliveries').where({ delivery_id: 'del-1' }).first();
    expect(del.event).toBe('pull_request');

    // Idempotent up
    await up(db);

    await down(db);
    expect(await db.schema.hasTable('github_webhook_deliveries')).toBe(false);
    expect(await db.schema.hasColumn('sessions', 'auto_ci_retry_count')).toBe(false);
    for (const col of [
      'auto_archive_on_merge',
      'auto_fix_ci',
      'max_auto_ci_retries',
      'auto_review_on_push',
      'issue_trigger_label',
    ]) {
      expect(await db.schema.hasColumn('repos', col)).toBe(false);
    }
  });
});
