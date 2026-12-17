/**
 * USD spend caps for sessions and loops (user daily/monthly caps dropped in 132).
 * Native ADD COLUMN only (no table rebuild — sessions/usage/loops reference these tables).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('sessions', 'max_budget_usd'))) {
    await knex.schema.alterTable('sessions', (table) => {
      table.float('max_budget_usd').nullable();
    });
  }
  if (!(await knex.schema.hasColumn('loops', 'max_budget_usd'))) {
    await knex.schema.alterTable('loops', (table) => {
      table.float('max_budget_usd').nullable();
    });
  }
  if (!(await knex.schema.hasColumn('loops', 'budget_period'))) {
    await knex.schema.alterTable('loops', (table) => {
      table.string('budget_period').notNullable().defaultTo('total');
    });
  }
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

export async function down(knex) {
  if (await knex.schema.hasColumn('sessions', 'max_budget_usd')) {
    await knex.raw('ALTER TABLE sessions DROP COLUMN max_budget_usd');
  }
  if (await knex.schema.hasColumn('loops', 'budget_period')) {
    await knex.raw('ALTER TABLE loops DROP COLUMN budget_period');
  }
  if (await knex.schema.hasColumn('loops', 'max_budget_usd')) {
    await knex.raw('ALTER TABLE loops DROP COLUMN max_budget_usd');
  }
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
