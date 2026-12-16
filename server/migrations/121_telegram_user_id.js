/**
 * Add `telegram_user_id` column to `user_telegram_settings` so inbound Telegram
 * authorization pins the immutable numeric `from.id` on first use.
 * Uses safe ALTER TABLE ADD COLUMN / native DROP COLUMN (no table rebuild).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('user_telegram_settings', 'telegram_user_id'))) {
    await knex.schema.alterTable('user_telegram_settings', (table) => {
      table.text('telegram_user_id').nullable();
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('user_telegram_settings', 'telegram_user_id')) {
    await knex.raw('ALTER TABLE user_telegram_settings DROP COLUMN telegram_user_id');
  }
}
