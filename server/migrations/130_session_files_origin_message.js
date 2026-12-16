/**
 * Link session files that came from a chat / initial-prompt attachment
 * back to that user message. Native ADD COLUMN so Knex does not rebuild
 * session_files (other tables may reference it later).
 */
export async function up(knex) {
  if (await knex.schema.hasColumn('session_files', 'origin_message_id')) return;
  await knex.raw(
    'ALTER TABLE session_files ADD COLUMN origin_message_id INTEGER REFERENCES session_messages(id)'
  );
  await knex.raw(
    'CREATE INDEX IF NOT EXISTS session_files_origin_message_id_idx ON session_files (origin_message_id)'
  );
}

export async function down(knex) {
  if (!(await knex.schema.hasColumn('session_files', 'origin_message_id'))) return;
  await knex.raw('DROP INDEX IF EXISTS session_files_origin_message_id_idx');
  await knex.raw('ALTER TABLE session_files DROP COLUMN origin_message_id');
}
