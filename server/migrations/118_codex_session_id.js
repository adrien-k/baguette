/**
 * Add codex_session_id column to agents for Codex ACP session resume.
 *
 * Plain ADD COLUMN — no table rebuild (SQLite 3.35+).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('agents', 'codex_session_id'))) {
    await knex.raw('ALTER TABLE agents ADD COLUMN codex_session_id TEXT');
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('agents', 'codex_session_id')) {
    await knex.raw('ALTER TABLE agents DROP COLUMN codex_session_id');
  }
}
