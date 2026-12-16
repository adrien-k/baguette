/**
 * Add per-repo PR automation settings, per-session CI auto-fix retry counter,
 * and github_webhook_deliveries for idempotent webhook deduplication.
 * Uses native SQLite ALTER TABLE ADD/DROP COLUMN (no table rebuilds).
 */

const REPO_COLUMNS = [
  ['auto_archive_on_merge', 'INTEGER NOT NULL DEFAULT 0'],
  ['auto_fix_ci', 'INTEGER NOT NULL DEFAULT 0'],
  ['max_auto_ci_retries', 'INTEGER NOT NULL DEFAULT 2'],
  ['auto_review_on_push', 'INTEGER NOT NULL DEFAULT 0'],
  ['issue_trigger_label', 'TEXT'],
];

export async function up(knex) {
  for (const [col, def] of REPO_COLUMNS) {
    if (!(await knex.schema.hasColumn('repos', col))) {
      await knex.raw(`ALTER TABLE repos ADD COLUMN ${col} ${def}`);
    }
  }

  if (!(await knex.schema.hasColumn('sessions', 'auto_ci_retry_count'))) {
    await knex.raw(
      'ALTER TABLE sessions ADD COLUMN auto_ci_retry_count INTEGER NOT NULL DEFAULT 0'
    );
  }

  if (!(await knex.schema.hasTable('github_webhook_deliveries'))) {
    await knex.schema.createTable('github_webhook_deliveries', (t) => {
      t.text('delivery_id').primary();
      t.text('event').notNullable();
      t.text('received_at').notNullable();
    });
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('github_webhook_deliveries');

  if (await knex.schema.hasColumn('sessions', 'auto_ci_retry_count')) {
    await knex.raw('ALTER TABLE sessions DROP COLUMN auto_ci_retry_count');
  }

  for (const [col] of [...REPO_COLUMNS].reverse()) {
    if (await knex.schema.hasColumn('repos', col)) {
      await knex.raw(`ALTER TABLE repos DROP COLUMN ${col}`);
    }
  }
}
