/**
 * Add composite indexes on hot-path query columns for usage, queued_messages, and sessions.
 * Uses native SQLite CREATE INDEX IF NOT EXISTS / DROP INDEX IF EXISTS (no table rebuilds).
 */
const HOT_TABLE_INDEXES = [
  {
    name: 'usage_session_agent_idx',
    sql: 'CREATE INDEX IF NOT EXISTS usage_session_agent_idx ON usage (session_id, agent_id)',
  },
  {
    name: 'usage_user_created_at_idx',
    sql: 'CREATE INDEX IF NOT EXISTS usage_user_created_at_idx ON usage (user_id, created_at)',
  },
  {
    name: 'queued_messages_session_kind_send_at_idx',
    sql: 'CREATE INDEX IF NOT EXISTS queued_messages_session_kind_send_at_idx ON queued_messages (session_id, kind, send_at)',
  },
  {
    name: 'sessions_repo_archived_idx',
    sql: 'CREATE INDEX IF NOT EXISTS sessions_repo_archived_idx ON sessions (repo_id, archived_at)',
  },
  {
    name: 'sessions_user_archived_activity_idx',
    sql: 'CREATE INDEX IF NOT EXISTS sessions_user_archived_activity_idx ON sessions (user_id, archived_at, last_activity_at)',
  },
];

export async function up(knex) {
  for (const idx of HOT_TABLE_INDEXES) {
    await knex.raw(idx.sql);
  }
}

export async function down(knex) {
  for (const idx of [...HOT_TABLE_INDEXES].reverse()) {
    await knex.raw(`DROP INDEX IF EXISTS ${idx.name}`);
  }
}
