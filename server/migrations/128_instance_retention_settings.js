/**
 * Nullable retention windows on the instance_settings singleton.
 * ADD COLUMN via alterTable (no table rebuild). down uses native DROP COLUMN.
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('instance_settings', 'auto_archive_merged_days'))) {
    await knex.schema.alterTable('instance_settings', (table) => {
      table.integer('auto_archive_merged_days').nullable();
    });
  }
  if (!(await knex.schema.hasColumn('instance_settings', 'event_log_retention_days'))) {
    await knex.schema.alterTable('instance_settings', (table) => {
      table.integer('event_log_retention_days').nullable();
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('instance_settings', 'event_log_retention_days')) {
    await knex.raw('ALTER TABLE instance_settings DROP COLUMN event_log_retention_days');
  }
  if (await knex.schema.hasColumn('instance_settings', 'auto_archive_merged_days')) {
    await knex.raw('ALTER TABLE instance_settings DROP COLUMN auto_archive_merged_days');
  }
}
