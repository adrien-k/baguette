/**
 * Account-level global session model (Settings → Agent): default SDK, model, and
 * parameters for global sessions, including inbound Slack and Telegram threads.
 * Native ALTER TABLE ADD COLUMN (no users table rebuild — see AGENTS.md).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('users', 'global_default_config_id'))) {
    await knex.raw(
      'ALTER TABLE users ADD COLUMN global_default_config_id INTEGER REFERENCES agent_configs(id)'
    );
  }
  if (!(await knex.schema.hasColumn('users', 'global_default_model'))) {
    await knex.raw('ALTER TABLE users ADD COLUMN global_default_model TEXT');
  }

  if (await knex.schema.hasTable('user_telegram_settings')) {
    const rows = await knex('user_telegram_settings')
      .whereNotNull('inbound_agent_config_id')
      .select('user_id', 'inbound_agent_config_id', 'inbound_model_json');
    for (const row of rows) {
      await knex('users')
        .where({ id: row.user_id })
        .whereNull('global_default_config_id')
        .update({
          global_default_config_id: row.inbound_agent_config_id,
          global_default_model: row.inbound_model_json ?? null,
        });
    }
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('users', 'global_default_model')) {
    await knex.raw('ALTER TABLE users DROP COLUMN global_default_model');
  }
  if (await knex.schema.hasColumn('users', 'global_default_config_id')) {
    await knex.raw('ALTER TABLE users DROP COLUMN global_default_config_id');
  }
}
