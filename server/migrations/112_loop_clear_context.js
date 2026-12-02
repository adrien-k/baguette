/**
 * Split single-session loop context handling: clear_context runs clears between
 * occurrences; limit_context_to_last_message only applies when clear_context is on.
 */
export async function up(knex) {
  await knex.schema.alterTable('loops', (t) => {
    t.boolean('clear_context').notNullable().defaultTo(false);
  });
  await knex('loops').where({ limit_context_to_last_message: 1 }).update({ clear_context: true });
}

export async function down(knex) {
  await knex.raw('ALTER TABLE loops DROP COLUMN clear_context');
}
