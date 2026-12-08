/**
 * Session files uploaded by users or saved by agents for download.
 */
export async function up(knex) {
  if (await knex.schema.hasTable('session_files')) return;
  await knex.schema.createTable('session_files', (t) => {
    t.increments('id').primary();
    t.integer('session_id').notNullable().references('id').inTable('sessions').onDelete('CASCADE');
    t.text('file_slug').notNullable();
    t.text('filename').notNullable();
    t.text('mime_type').notNullable().defaultTo('application/octet-stream');
    t.integer('size_bytes').notNullable().defaultTo(0);
    t.text('source').notNullable().defaultTo('user');
    t.text('description');
    t.integer('created_by_agent_id');
    t.datetime('created_at').notNullable();
    t.unique(['file_slug']);
  });
  await knex.schema.table('session_files', (t) => {
    t.index('session_id');
  });
}

export async function down(knex) {
  if (!(await knex.schema.hasTable('session_files'))) return;
  await knex.schema.dropTableIfExists('session_files');
}
