/**
 * Track which parent turn spawned a subagent (`agents.parent_turn_id`), and
 * mark one-shot per-turn parent notifications as delivered without erasing
 * `session_messages.notify_parent_agent_id` so subagents spawned during that
 * turn can still propagate the watcher to the parent's wake-up turn.
 */

export async function up(knex) {
  if (!(await knex.schema.hasColumn('agents', 'parent_turn_id'))) {
    await knex.raw('ALTER TABLE agents ADD COLUMN parent_turn_id INTEGER');
  }
  if (!(await knex.schema.hasColumn('session_messages', 'notify_parent_delivered'))) {
    await knex.raw(
      'ALTER TABLE session_messages ADD COLUMN notify_parent_delivered BOOLEAN NOT NULL DEFAULT 0'
    );
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('agents', 'parent_turn_id')) {
    await knex.raw('ALTER TABLE agents DROP COLUMN parent_turn_id');
  }
  if (await knex.schema.hasColumn('session_messages', 'notify_parent_delivered')) {
    await knex.raw('ALTER TABLE session_messages DROP COLUMN notify_parent_delivered');
  }
}
