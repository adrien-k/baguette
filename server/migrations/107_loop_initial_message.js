export async function up(knex) {
  await knex.schema.alterTable('loops', (t) => {
    // Optional message prepended to `prompt` when a single-session loop starts a new session.
    t.text('initial_message').nullable();
  });
}

export async function down(knex) {
  // Native DROP COLUMN — Knex's SQLite rebuild path would drop and recreate `loops`.
  await knex.raw('ALTER TABLE loops DROP COLUMN initial_message');
}
