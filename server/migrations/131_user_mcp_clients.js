/**
 * Per-user inbound MCP clients (tokens for Cursor, Claude Desktop, etc.).
 * Migrates the single `users.mcp_api_token_encrypted` column into one client
 * per user that had a token.
 *
 * SQLite: drop the users column with native ALTER TABLE — Knex dropColumn
 * rebuilds `users` and fails while sessions/user_repos reference it.
 */

export async function up(knex) {
  const hasClients = await knex.schema.hasTable('user_mcp_clients');
  if (!hasClients) {
    await knex.schema.createTable('user_mcp_clients', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
      t.string('label').notNullable();
      t.text('token_encrypted').nullable();
      t.text('allowed_repo_ids_json').nullable();
      t.boolean('read_only').notNullable().defaultTo(false);
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
      t.index(['user_id']);
    });
  }

  if (!(await knex.schema.hasColumn('users', 'mcp_api_token_encrypted'))) return;

  const rows = await knex('users')
    .select('id', 'mcp_api_token_encrypted')
    .whereNotNull('mcp_api_token_encrypted');
  const now = new Date().toISOString();
  for (const row of rows) {
    if (!row.mcp_api_token_encrypted) continue;
    await knex('user_mcp_clients').insert({
      user_id: row.id,
      label: 'Default',
      token_encrypted: row.mcp_api_token_encrypted,
      allowed_repo_ids_json: null,
      read_only: 0,
      created_at: now,
      updated_at: now,
    });
  }

  await knex.raw('ALTER TABLE users DROP COLUMN mcp_api_token_encrypted');
}

export async function down(knex) {
  if (!(await knex.schema.hasColumn('users', 'mcp_api_token_encrypted'))) {
    await knex.raw('ALTER TABLE users ADD COLUMN mcp_api_token_encrypted TEXT');
  }

  if (await knex.schema.hasTable('user_mcp_clients')) {
    const clients = await knex('user_mcp_clients')
      .select('user_id', 'token_encrypted')
      .whereNotNull('token_encrypted')
      .orderBy('id', 'asc');
    const seen = new Set();
    for (const row of clients) {
      if (seen.has(row.user_id)) continue;
      seen.add(row.user_id);
      await knex('users')
        .where({ id: row.user_id })
        .update({ mcp_api_token_encrypted: row.token_encrypted });
    }
    await knex.schema.dropTable('user_mcp_clients');
  }
}
