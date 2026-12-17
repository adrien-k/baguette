/**
 * Drop per-user daily/monthly USD caps. Session and loop budgets stay.
 * Native DROP COLUMN (no table rebuild — other tables FK to users).
 */
export async function up(knex) {
  if (await knex.schema.hasColumn('users', 'budget_alert_pct')) {
    await knex.raw('ALTER TABLE users DROP COLUMN budget_alert_pct');
  }
  if (await knex.schema.hasColumn('users', 'monthly_budget_usd')) {
    await knex.raw('ALTER TABLE users DROP COLUMN monthly_budget_usd');
  }
  if (await knex.schema.hasColumn('users', 'daily_budget_usd')) {
    await knex.raw('ALTER TABLE users DROP COLUMN daily_budget_usd');
  }
}

export async function down(knex) {
  if (!(await knex.schema.hasColumn('users', 'daily_budget_usd'))) {
    await knex.schema.alterTable('users', (table) => {
      table.float('daily_budget_usd').nullable();
    });
  }
  if (!(await knex.schema.hasColumn('users', 'monthly_budget_usd'))) {
    await knex.schema.alterTable('users', (table) => {
      table.float('monthly_budget_usd').nullable();
    });
  }
  if (!(await knex.schema.hasColumn('users', 'budget_alert_pct'))) {
    await knex.schema.alterTable('users', (table) => {
      table.integer('budget_alert_pct').notNullable().defaultTo(80);
    });
  }
}
