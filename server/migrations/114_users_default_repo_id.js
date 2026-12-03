/**
 * Default repository for the All-sessions builder (Settings → Repositories).
 * Native ALTER TABLE ADD COLUMN — no users table rebuild (see AGENTS.md).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('users', 'default_repo_id'))) {
    await knex.raw(
      'ALTER TABLE users ADD COLUMN default_repo_id INTEGER REFERENCES repos(id) ON DELETE SET NULL'
    );
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('users', 'default_repo_id')) {
    await knex.raw('ALTER TABLE users DROP COLUMN default_repo_id');
  }
}
