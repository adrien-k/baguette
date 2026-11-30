/**
 * Telegram text formatting, HTML escaping/sanitization, and Markdown-to-plain converters.
 */

const ALLOWED_TELEGRAM_HTML_TAGS =
  'b|strong|i|em|u|ins|s|strike|del|span|tg-spoiler|a|code|pre|blockquote|tg-emoji';

const TELEGRAM_HTML_TAG_REGEX = new RegExp(
  `</?(?:${ALLOWED_TELEGRAM_HTML_TAGS})(?:\\s+[^>]*)?>`,
  'gi'
);

const NAKED_AMPERSAND_REGEX = /&(?!([a-zA-Z]+|#\d+|#x[a-fA-F0-9]+);)/g;
const HTML_TAG_REGEX = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^>]*)?>/g;

/**
 * Escapes characters that have special meaning in HTML (`&`, `<`, `>`).
 *
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function escapeTelegramHtml(text) {
  if (text == null) return '';
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeNakedAmpersands(text) {
  return text.replace(NAKED_AMPERSAND_REGEX, '&amp;');
}

/**
 * Normalizes user/agent text intended for Telegram HTML formatting.
 *
 * Preserves supported Telegram HTML tags (<b>, <i>, <code>, <pre>, <a>, etc.)
 * while escaping naked ampersands (including inside tag attributes like href)
 * and unsupported/unclosed angle brackets.
 *
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function sanitizeTelegramHtml(text) {
  if (text == null) return '';
  const str = String(text);

  let out = '';
  let lastIndex = 0;
  TELEGRAM_HTML_TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = TELEGRAM_HTML_TAG_REGEX.exec(str)) !== null) {
    if (match.index > lastIndex) {
      const chunk = str.slice(lastIndex, match.index);
      out += escapeNakedAmpersands(chunk).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    out += escapeNakedAmpersands(match[0]);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < str.length) {
    const tail = str.slice(lastIndex);
    out += escapeNakedAmpersands(tail).replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  return out;
}

/**
 * Converts standard Markdown into clean plain text suitable for Telegram messages.
 *
 * Strips code fences, bold/italic markers, heading symbols, blockquotes, and HTML tags,
 * converts links to readable `label (url)` format, and normalizes list bullets,
 * while preserving code bodies, snake_case identifiers, and comparison operators.
 *
 * @param {string | null | undefined} md
 * @returns {string}
 */
export function markdownToPlainText(md) {
  if (md == null) return '';
  let s = String(md);

  // Normalize Windows line endings
  s = s.replace(/\r\n/g, '\n');

  // Protect code blocks and inline code so code contents (generics, snake_case, `*`, `>`)
  // are not mangled by subsequent Markdown/HTML stripping rules.
  const codeSlots = [];
  let tokenPrefix = '@@TG_CODE_SLOT_';
  while (s.includes(tokenPrefix)) {
    tokenPrefix = `${tokenPrefix}X_`;
  }
  const stashCode = (body) => {
    const idx = codeSlots.length;
    codeSlots.push(body);
    return `${tokenPrefix}${idx}@@`;
  };

  // Strip fenced code block markers while preserving body verbatim
  s = s.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, body) => stashCode(body));

  // Strip inline code backticks while preserving body verbatim
  s = s.replace(/`([^`\n]+)`/g, (_, body) => stashCode(body));

  // HTML breaks and links
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<a\s+(?:[^>]*?\s+)?href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, (m, url, text) => {
    const t = text.trim();
    const u = url.trim();
    return t === u ? u : `${t} (${u})`;
  });
  s = s.replace(HTML_TAG_REGEX, '');

  // Headings (#, ##, etc.)
  s = s.replace(/^#{1,6}\s+(.*)$/gm, '$1');

  // Blockquotes (> text)
  s = s.replace(/^[ \t]*>[ \t]?/gm, '');

  // Horizontal rules (before bullet lists so `---` / `***` aren't treated as bullets)
  s = s.replace(/^(?:[-*_]){3,}\s*$/gm, '---');

  // Bullet lists: convert leading *, +, - bullets to clean bullet •
  s = s.replace(/^([ \t]*)[*+-][ \t]+/gm, '$1• ');

  // Images: ![alt](url) -> alt (url)
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, url) => (alt ? `${alt} (${url})` : url));

  // Links: [label](url) -> label (url) or url if label === url
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, text, url) => {
    const t = text.trim();
    const u = url.trim();
    return t === u ? u : `${t} (${u})`;
  });

  // Strikethrough ~~text~~
  s = s.replace(/~~([^~]+)~~/g, '$1');

  // Bold & italic: ***text***, ___text___, **text**, __text__, *text*, _text_
  // Avoid stripping intraword underscores like `foo_bar_baz` or URLs.
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '$1');
  s = s.replace(/(?<![\w_])___([^_]+)___(?![\w_])/g, '$1');
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/(?<![\w_])__([^_]+)__(?![\w_])/g, '$1');
  s = s.replace(/(?<=[^*\w]|^)\*([^*\n]+)\*(?=[^*\w]|$)/g, '$1');
  s = s.replace(/(?<![\w_])_([^_\n]+)_(?![\w_])/g, '$1');

  // Restore protected code bodies
  if (codeSlots.length > 0) {
    const restoreRe = new RegExp(`${tokenPrefix}(\\d+)@@`, 'g');
    s = s.replace(restoreRe, (_, idx) => codeSlots[Number(idx)]);
  }

  // Collapse 3+ consecutive newlines to 2
  s = s.replace(/\n{3,}/g, '\n\n');

  return s.trim();
}

/**
 * Normalizes user- or agent-supplied parse mode string into standard Telegram values.
 * Returns `undefined` (plain text) for empty, plain, or unrecognized values.
 *
 * @param {string | null | undefined} mode
 * @returns {'HTML' | 'MarkdownV2' | 'Markdown' | undefined}
 */
export function normalizeParseMode(mode) {
  if (!mode || typeof mode !== 'string') return undefined;
  const upper = mode.trim().toUpperCase();
  if (upper === 'HTML') return 'HTML';
  if (upper === 'MARKDOWNV2' || upper === 'MARKDOWN_V2') return 'MarkdownV2';
  if (upper === 'MARKDOWN') return 'Markdown';
  return undefined;
}
