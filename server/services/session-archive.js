/** Message types kept when a session is archived (chat transcript only). */
export const ARCHIVE_RETAINED_MESSAGE_TYPES = ['user', 'assistant'];

function parseAssistantPayload(messageJson) {
  try {
    const payload = JSON.parse(messageJson);
    if (payload?.type !== 'assistant' || !Array.isArray(payload.blocks)) return null;
    return payload;
  } catch {
    return null;
  }
}

function isThinkingOnlyAssistant(blocks) {
  return blocks.length > 0 && blocks.every((block) => block?.type === 'thinking');
}

/**
 * Decide which assistant rows to delete or rewrite when archiving.
 * Pure: callers persist the plan (the messages service owns the writes).
 * @param {Array<{ id: number, message_json: string }>} assistantRows
 * @returns {{ deleteIds: number[], updates: Array<{ id: number, message_json: string }> }}
 */
export function planAssistantArchiveEdits(assistantRows) {
  const deleteIds = [];
  const updates = [];
  for (const row of assistantRows) {
    const payload = parseAssistantPayload(row.message_json);
    if (!payload) continue;

    const blocks = payload.blocks;
    if (isThinkingOnlyAssistant(blocks)) {
      deleteIds.push(row.id);
      continue;
    }

    const nextBlocks = blocks.filter((block) => block?.type !== 'thinking');
    if (nextBlocks.length === blocks.length) continue;

    if (nextBlocks.length === 0) {
      deleteIds.push(row.id);
      continue;
    }

    updates.push({
      id: row.id,
      message_json: JSON.stringify({ ...payload, blocks: nextBlocks }),
    });
  }
  return { deleteIds, updates };
}

/**
 * Drop tool calls, system status, plans, turn results, and other non-chat rows.
 * User rows include Baguette-initiated prompts (`source: 'baguette'` in message_json).
 * Assistant rows lose thinking blocks; thinking-only assistant rows are removed.
 *
 * Writes run on the messages service. This wrapper keeps the `(db, sessionId)`
 * signature for the archive backfill script and unit tests.
 */
export async function trimSessionMessagesForArchive(db, sessionId) {
  const { trimSessionMessagesInDb } = await import('./feathers/messages.service.js');
  return trimSessionMessagesInDb(db, sessionId);
}
