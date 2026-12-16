/**
 * Server-side user_sessions table for revocable, expiring session cookies.
 */
export async function up(knex) {
  if (await knex.schema.hasTable('user_sessions')) return;
  await knex.schema.createTable('user_sessions', (t) => {
    t.text('id').primary();
    t.integer('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.text('created_at').notNullable();
    t.text('expires_at').notNullable();
    t.text('revoked_at').nullable();
  });
  await knex.schema.table('user_sessions', (t) => {
    t.index(['user_id', 'revoked_at'], 'user_sessions_user_revoked_idx');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('user_sessions');
}
