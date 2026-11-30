export async function up(knex) {
  await knex.schema.alterTable('loops', (t) => {
    // Single-session loops: each run clears SDK context and continues from the last assistant message.
    t.boolean('limit_context_to_last_message').notNullable().defaultTo(false);
  });
}

export async function down(knex) {
  // Native DROP COLUMN — Knex's SQLite rebuild path would drop and recreate `loops`.
  await knex.raw('ALTER TABLE loops DROP COLUMN limit_context_to_last_message');
}
