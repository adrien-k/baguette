import { describe, it, expect, afterEach } from 'vitest';
import knex from 'knex';
import { up as addRepoAutomations } from '../124_repo_automations.js';
import { up, down } from '../127_drop_github_webhooks.js';

describe('127_drop_github_webhooks migration', () => {
  let db;

  afterEach(async () => {
    if (db) await db.destroy();
    db = null;
  });

  it('drops webhook automation schema and restores it on down', async () => {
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

    await addRepoAutomations(db);
    expect(await db.schema.hasTable('github_webhook_deliveries')).toBe(true);
    expect(await db.schema.hasColumn('repos', 'auto_archive_on_merge')).toBe(true);
    expect(await db.schema.hasColumn('sessions', 'auto_ci_retry_count')).toBe(true);

    await up(db);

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

    await down(db);
    expect(await db.schema.hasTable('github_webhook_deliveries')).toBe(true);
    expect(await db.schema.hasColumn('repos', 'auto_archive_on_merge')).toBe(true);
    expect(await db.schema.hasColumn('sessions', 'auto_ci_retry_count')).toBe(true);
  });
});
