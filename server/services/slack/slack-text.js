/** Pure text helpers for Slack messages. */

const SLACK_REPLY_MAX_CHARS = 3500;

/** 1:1 DMs with the bot (`channel_type: im` or a `D…` channel id). Group DMs are not. */
export function isSlackDirectMessage(event) {
  if (event?.channel_type === 'im') return true;
  return typeof event?.channel === 'string' && event.channel.startsWith('D');
}

/** Removes the `<@BOTID>` mention(s) from a message. */
export function stripBotMention(text, botUserId) {
  return String(text ?? '')
    .replace(new RegExp(`<@${botUserId}(\\|[^>]*)?>`, 'g'), '')
    .trim();
}

/** Text of an assistant message row (`message_json`), or '' for tool-only or invalid rows. */
export function extractAssistantText(messageJson) {
  let parsed;
  try {
    parsed = JSON.parse(messageJson);
  } catch {
    return '';
  }
  // Stored rows use `blocks`; SDK-shaped payloads use `message.content`.
  const content = parsed?.blocks ?? parsed?.message?.content ?? parsed?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/** Best-effort GitHub-flavoured markdown → Slack mrkdwn, trimmed to a Slack-friendly length. */
export function toSlackMrkdwn(markdown) {
  let text = String(markdown ?? '')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<$2|$1>');
  if (text.length > SLACK_REPLY_MAX_CHARS) {
    text = `${text.slice(0, SLACK_REPLY_MAX_CHARS).trimEnd()}…\n_(truncated — full reply in Baguette)_`;
  }
  return text;
}
