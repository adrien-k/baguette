/**
 * Enforce at most one owner=1 row in users via a native SQLite partial unique index
 * (no users table rebuild — see AGENTS.md).
 */
export async function up(knex) {
  await knex.raw(
    'CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner_idx ON users (owner) WHERE owner = 1'
  );
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS users_single_owner_idx');
}
