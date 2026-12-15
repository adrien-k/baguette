/**
 * Per-user, per-integration settings (`user_integration_settings`):
 * - `default_chat_id` (per Telegram bot)
 * - `allowed_repo_ids_json` (per Slack app or Telegram bot)
 *
 * Migrates existing `user_telegram_settings` (`default_chat_id`, `allowed_repo_ids_json`)
 * into `user_integration_settings` for each existing Telegram integration.
 */

export async function up(knex) {
  const hasTable = await knex.schema.hasTable('user_integration_settings');
  if (!hasTable) {
    await knex.schema.createTable('user_integration_settings', (t) => {
      t.increments('id').primary();
      t.integer('user_id').references('id').inTable('users').notNullable();
      t.integer('integration_id').references('id').inTable('integrations').notNullable();
      t.string('default_chat_id').nullable();
      t.text('allowed_repo_ids_json').nullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
      t.unique(['user_id', 'integration_id']);
    });
  }

  const hasUserTelegramSettings = await knex.schema.hasTable('user_telegram_settings');
  const hasIntegrations = await knex.schema.hasTable('integrations');
  if (!hasUserTelegramSettings || !hasIntegrations) return;

  const telegramIntegrations = await knex('integrations').where({ type: 'telegram' }).select('id');
  if (!telegramIntegrations.length) return;

  const userSettingsRows = await knex('user_telegram_settings')
    .whereNotNull('default_chat_id')
    .orWhereNotNull('allowed_repo_ids_json')
    .select('user_id', 'default_chat_id', 'allowed_repo_ids_json');

  for (const userRow of userSettingsRows) {
    if (!userRow.default_chat_id && !userRow.allowed_repo_ids_json) continue;
    for (const integration of telegramIntegrations) {
      const existing = await knex('user_integration_settings')
        .where({ user_id: userRow.user_id, integration_id: integration.id })
        .first();
      if (!existing) {
        await knex('user_integration_settings').insert({
          user_id: userRow.user_id,
          integration_id: integration.id,
          default_chat_id: userRow.default_chat_id ?? null,
          allowed_repo_ids_json: userRow.allowed_repo_ids_json ?? null,
        });
      }
    }
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('user_integration_settings');
}
