/**
 * Track the originating parent turn (`parent_turn_id`) on user/queued messages
 * sent to a subagent so follow-up turns on the same subagent propagate the
 * caller turn's per-turn watcher rather than reusing the initial spawn turn.
 */

export async function up(knex) {
  if (!(await knex.schema.hasColumn('session_messages', 'parent_turn_id'))) {
    await knex.raw('ALTER TABLE session_messages ADD COLUMN parent_turn_id INTEGER');
  }
  if (!(await knex.schema.hasColumn('queued_messages', 'parent_turn_id'))) {
    await knex.raw('ALTER TABLE queued_messages ADD COLUMN parent_turn_id INTEGER');
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('session_messages', 'parent_turn_id')) {
    await knex.raw('ALTER TABLE session_messages DROP COLUMN parent_turn_id');
  }
  if (await knex.schema.hasColumn('queued_messages', 'parent_turn_id')) {
    await knex.raw('ALTER TABLE queued_messages DROP COLUMN parent_turn_id');
  }
}
