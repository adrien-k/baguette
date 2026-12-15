/**
 * Slack as an `integrations` type. Inbound Slack never went live — no backfill.
 *
 * `023_slack_apps` already shipped (bot-token posting). This file is the only later Slack
 * migration: drop that unused table and add Slack-only identity/secrets on `integrations`.
 *
 * - Extra Slack secrets live in `slack_integration_secrets` (1:1 with `integrations`).
 * - `slack_user_links` points at `integrations.id`.
 * - Thread→session mapping uses `integration_threads` (from 109).
 * - `slack_session_allowed_users` stays Slack-only.
 * Native DDL only — never rebuild `sessions` (see AGENTS.md).
 */

async function dropColumnIfExists(knex, table, column) {
  if (await knex.schema.hasColumn(table, column)) {
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

export async function up(knex) {
  await knex.schema.dropTableIfExists('slack_session_threads');
  await knex.schema.dropTableIfExists('slack_threads');
  await knex.schema.dropTableIfExists('slack_user_links');

  await knex.raw('DROP INDEX IF EXISTS sessions_slack_app_idx');
  await knex.raw('DROP INDEX IF EXISTS sessions_slack_assistant_idx');
  await dropColumnIfExists(knex, 'sessions', 'slack_app_id');
  await dropColumnIfExists(knex, 'sessions', 'slack_owner');
  await dropColumnIfExists(knex, 'sessions', 'slack_approvals');

  await knex.schema.dropTableIfExists('slack_apps');

  if (!(await knex.schema.hasTable('slack_integration_secrets'))) {
    await knex.schema.createTable('slack_integration_secrets', (t) => {
      t.integer('integration_id')
        .primary()
        .references('id')
        .inTable('integrations')
        .onDelete('CASCADE');
      t.text('app_token_encrypted').nullable();
      t.text('client_secret_encrypted').nullable();
      t.text('signing_secret_encrypted').nullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
    });
  }

  if (!(await knex.schema.hasTable('slack_user_links'))) {
    await knex.schema.createTable('slack_user_links', (t) => {
      t.increments('id').primary();
      t.integer('integration_id').references('id').inTable('integrations').notNullable();
      t.string('slack_user_id').notNullable();
      t.integer('user_id').references('id').inTable('users').notNullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.unique(['integration_id', 'slack_user_id']);
    });
  }

  if (!(await knex.schema.hasTable('slack_session_allowed_users'))) {
    await knex.schema.createTable('slack_session_allowed_users', (t) => {
      t.integer('session_id').references('id').inTable('sessions').notNullable();
      t.string('slack_user_id').notNullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.primary(['session_id', 'slack_user_id']);
    });
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('slack_session_allowed_users');
  await knex.schema.dropTableIfExists('slack_user_links');
  await knex.schema.dropTableIfExists('slack_integration_secrets');

  if (!(await knex.schema.hasTable('slack_apps'))) {
    await knex.schema.createTable('slack_apps', (t) => {
      t.increments('id').primary();
      t.string('name').notNullable().unique();
      t.text('bot_token_encrypted').notNullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
    });
  }
}
