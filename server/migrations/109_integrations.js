/**
 * Per-user messaging integrations (e.g. Telegram bots), external thread-to-session mappings,
 * and session integration metadata columns.
 *
 * Uses native SQLite `ADD COLUMN` / `DROP COLUMN` and `CREATE/DROP INDEX` on `sessions`
 * to avoid table rebuilds and foreign key churn.
 */
export async function up(knex) {
  const hasIntegrations = await knex.schema.hasTable('integrations');
  if (!hasIntegrations) {
    await knex.schema.createTable('integrations', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
      t.string('type').notNullable();
      t.string('name').notNullable();
      t.boolean('enabled').notNullable().defaultTo(true);
      t.text('token_encrypted').notNullable();
      t.text('config_json').notNullable().defaultTo('{}');
      t.integer('last_update_id').nullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
      t.unique(['user_id', 'name']);
      t.index(['user_id', 'type']);
    });
  }

  const hasThreads = await knex.schema.hasTable('integration_threads');
  if (!hasThreads) {
    await knex.schema.createTable('integration_threads', (t) => {
      t.increments('id').primary();
      t.integer('integration_id')
        .notNullable()
        .references('id')
        .inTable('integrations')
        .onDelete('CASCADE');
      t.string('external_chat_id').notNullable();
      t.string('external_thread_id').notNullable().defaultTo('');
      t.integer('session_id').nullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
      t.unique(['integration_id', 'external_chat_id', 'external_thread_id']);
      t.index(['session_id']);
    });
  }

  if (!(await knex.schema.hasColumn('sessions', 'integration_id'))) {
    await knex.raw('ALTER TABLE sessions ADD COLUMN integration_id INTEGER NULL');
  }
  if (!(await knex.schema.hasColumn('sessions', 'integration_context_json'))) {
    await knex.raw('ALTER TABLE sessions ADD COLUMN integration_context_json TEXT NULL');
  }

  await knex.raw(
    'CREATE INDEX IF NOT EXISTS sessions_integration_id_idx ON sessions (integration_id)'
  );
  await knex.raw(
    'CREATE INDEX IF NOT EXISTS sessions_user_integration_idx ON sessions (user_id, integration_id)'
  );
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS sessions_user_integration_idx');
  await knex.raw('DROP INDEX IF EXISTS sessions_integration_id_idx');

  if (await knex.schema.hasColumn('sessions', 'integration_context_json')) {
    await knex.raw('ALTER TABLE sessions DROP COLUMN integration_context_json');
  }
  if (await knex.schema.hasColumn('sessions', 'integration_id')) {
    await knex.raw('ALTER TABLE sessions DROP COLUMN integration_id');
  }

  await knex.schema.dropTableIfExists('integration_threads');
  await knex.schema.dropTableIfExists('integrations');
}
