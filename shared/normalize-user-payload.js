import { normalizeLegacyUserContentBlocks } from './user-message-content.js';
import { isMcpMessageSender } from './mcp-message-sender.js';

/** The fields that mark a user message as coming from Slack (see slack-user-message.js). */
function slackFields(parsed) {
  return parsed.source === 'slack' && parsed.slack ? { source: 'slack', slack: parsed.slack } : {};
}

/**
 * Normalize a user payload for storage.
 *
 * Accepts both the canonical shape and the legacy SDK envelope
 * (`{ message: { content: [...] } }`), folding the latter's text blocks into a
 * plain string. Rows whose content is only `tool_result` blocks are flagged
 * `legacy_tool_result_carrier` so `parseMessageRow` can hide them.
 * `file_reference` blocks are kept as a typed content array.
 *
 * @param {object} parsed
 */
export function normalizeUserPayloadForStorage(parsed) {
  if (parsed?.type === 'user' && (parsed.source === 'mcp' || parsed.subtype === 'mcp')) {
    const mcpSender = isMcpMessageSender(parsed.mcp_sender) ? parsed.mcp_sender : undefined;
    const withSender = (base) => (mcpSender ? { ...base, mcp_sender: mcpSender } : base);
    if (typeof parsed.content === 'string') {
      return withSender({
        type: 'user',
        source: 'mcp',
        content: parsed.content,
        subtype: 'mcp',
      });
    }
    const legacyContent = parsed.message?.content;
    let content = '';
    if (typeof legacyContent === 'string') content = legacyContent;
    else if (Array.isArray(legacyContent)) {
      content = legacyContent
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n\n');
    }
    return withSender({ type: 'user', source: 'mcp', content, subtype: 'mcp' });
  }
  if (parsed?.type === 'user' && typeof parsed.content === 'string') {
    if (parsed.source === 'loop' || parsed.subtype === 'loop') {
      const out = { type: 'user', content: parsed.content, source: 'loop', subtype: 'loop' };
      if (parsed.title) out.title = parsed.title;
      const carriedId = carriedMessageId(parsed);
      if (carriedId != null) out.carried_message_id = carriedId;
      return out;
    }
    return parsed;
  }
  if (parsed?.type === 'user' && Array.isArray(parsed.content)) {
    const out = { type: 'user', content: parsed.content, ...slackFields(parsed) };
    if (parsed.source === 'baguette' || parsed.subtype === 'baguette') {
      out.source = 'baguette';
      if (parsed.title) out.title = parsed.title;
      out.subtype = 'baguette';
      if (isMcpMessageSender(parsed.mcp_sender)) out.mcp_sender = parsed.mcp_sender;
    }
    if (parsed.source === 'loop' || parsed.subtype === 'loop') {
      out.source = 'loop';
      if (parsed.title) out.title = parsed.title;
      out.subtype = 'loop';
      const carriedId = carriedMessageId(parsed);
      if (carriedId != null) out.carried_message_id = carriedId;
    }
    return out;
  }
  if (parsed?.type !== 'user') return parsed;

  const legacyContent = parsed.message?.content;
  let content = '';
  if (typeof legacyContent === 'string') content = legacyContent;
  else if (Array.isArray(legacyContent)) {
    const legacy = normalizeLegacyUserContentBlocks(legacyContent);
    if (legacy?.legacy_tool_result_carrier) {
      return { type: 'user', legacy_tool_result_carrier: true, content: '' };
    }
    if (legacy) {
      content = legacy.content;
    }
  }

  const out = { type: 'user', content, ...slackFields(parsed) };
  if (parsed.source === 'baguette' || parsed.subtype === 'baguette') {
    out.source = 'baguette';
    if (parsed.title) out.title = parsed.title;
    out.subtype = 'baguette';
    if (isMcpMessageSender(parsed.mcp_sender)) out.mcp_sender = parsed.mcp_sender;
  }
  if (parsed.source === 'loop' || parsed.subtype === 'loop') {
    out.source = 'loop';
    if (parsed.title) out.title = parsed.title;
    out.subtype = 'loop';
    const carriedId = carriedMessageId(parsed);
    if (carriedId != null) out.carried_message_id = carriedId;
  }
  return out;
}

function carriedMessageId(parsed) {
  const id = parsed?.carried_message_id;
  if (Number.isInteger(id) && id > 0) return id;
  return null;
}
