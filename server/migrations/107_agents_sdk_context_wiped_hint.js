/**
 * Add sdk_context_wiped_hint flag to agents so changing an agent's SDK injects a
 * one-time hidden hint on the next turn explaining that context was wiped.
 *
 * Plain ADD COLUMN — no table rebuild (SQLite 3.35+).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('agents', 'sdk_context_wiped_hint'))) {
    await knex.raw(
      'ALTER TABLE agents ADD COLUMN sdk_context_wiped_hint INTEGER NOT NULL DEFAULT 0'
    );
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('agents', 'sdk_context_wiped_hint')) {
    await knex.raw('ALTER TABLE agents DROP COLUMN sdk_context_wiped_hint');
  }
}
