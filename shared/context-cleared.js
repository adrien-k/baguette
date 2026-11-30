/** Chat status line when an agent's SDK conversation is discarded. */
export const CONTEXT_CLEARED_STATUS = 'Context cleared';

/** System row that stands in for a previous assistant message after a context clear. */
export const CARRIED_ASSISTANT_SUBTYPE = 'carried_assistant';

export const CARRIED_ASSISTANT_PLACEHOLDER = 'Previous assistant message';

/** Heading of the hidden prompt section that carries the previous assistant reply. */
export const CARRIED_ASSISTANT_PROMPT_HEADING = 'Previous assistant message:';

/**
 * Plain text of an assistant payload (typed `blocks` or a legacy content array).
 * Thinking blocks are omitted — they are not part of the reply the next turn should see.
 * @param {object|null|undefined} payload
 */
export function assistantPlainTextFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const blocks = assistantBlocks(payload);
  const parts = [];
  for (const block of blocks) {
    if (block?.type === 'text' && block.text) parts.push(String(block.text));
  }
  return parts.join('\n\n').trim();
}

function assistantBlocks(payload) {
  if (Array.isArray(payload.blocks)) return payload.blocks;
  const envelope = payload.message;
  if (envelope && Array.isArray(envelope.content)) return envelope.content;
  if (Array.isArray(payload.content)) return payload.content;
  return [];
}

/**
 * Hidden prompt prefix so a fresh SDK session still sees the previous assistant reply.
 * @param {string} assistantText
 */
export function carriedAssistantPromptHint(assistantText) {
  const text = String(assistantText ?? '').trim();
  if (!text) return '';
  return (
    'The conversation context was cleared. Only the previous assistant message is included below; earlier turns are not in this context.\n\n' +
    `${CARRIED_ASSISTANT_PROMPT_HEADING}\n${text}`
  );
}

/** @param {number} sourceMessageId */
export function carriedAssistantMessagePayload(sourceMessageId) {
  return {
    type: 'system',
    subtype: CARRIED_ASSISTANT_SUBTYPE,
    source_message_id: sourceMessageId,
    status: CARRIED_ASSISTANT_PLACEHOLDER,
  };
}
