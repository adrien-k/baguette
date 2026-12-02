/**
 * One-shot parent wake-ups on a specific user message (sent or queued).
 *
 * `notify_parent_agent_id` is the agent that should receive the child's last
 * assistant message when that user message's turn ends.
 *
 * `origin_queued_message_id` keeps WatchAgent `end_of_message_turn` (the
 * `queued_message_id` CreateAgentMessage returned) valid after that row is
 * replaced:
 * - On `session_messages`: the original queued id after a turn-queue row is
 *   flushed into chat.
 * - On `queued_messages`: a kind=scheduled row is deleted when it fires. If the
 *   agent is still running, `messages.create` re-queues it as a new kind=turn
 *   row; that replacement stores the scheduled id here so
 *   `end_of_message_turn: <queued_message_id>` still resolves until flush.
 */

export async function up(knex) {
  if (!(await knex.schema.hasColumn('session_messages', 'notify_parent_agent_id'))) {
    await knex.raw(
      'ALTER TABLE session_messages ADD COLUMN notify_parent_agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL'
    );
  }
  if (!(await knex.schema.hasColumn('session_messages', 'origin_queued_message_id'))) {
    await knex.raw('ALTER TABLE session_messages ADD COLUMN origin_queued_message_id INTEGER');
  }
  if (!(await knex.schema.hasColumn('queued_messages', 'notify_parent_agent_id'))) {
    await knex.raw(
      'ALTER TABLE queued_messages ADD COLUMN notify_parent_agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL'
    );
  }
  if (!(await knex.schema.hasColumn('queued_messages', 'origin_queued_message_id'))) {
    await knex.raw('ALTER TABLE queued_messages ADD COLUMN origin_queued_message_id INTEGER');
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('session_messages', 'notify_parent_agent_id')) {
    await knex.raw('ALTER TABLE session_messages DROP COLUMN notify_parent_agent_id');
  }
  if (await knex.schema.hasColumn('session_messages', 'origin_queued_message_id')) {
    await knex.raw('ALTER TABLE session_messages DROP COLUMN origin_queued_message_id');
  }
  if (await knex.schema.hasColumn('queued_messages', 'notify_parent_agent_id')) {
    await knex.raw('ALTER TABLE queued_messages DROP COLUMN notify_parent_agent_id');
  }
  if (await knex.schema.hasColumn('queued_messages', 'origin_queued_message_id')) {
    await knex.raw('ALTER TABLE queued_messages DROP COLUMN origin_queued_message_id');
  }
}
