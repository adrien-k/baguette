import {
  createSessionFileContentBlock,
  formatSessionFileSize,
  isSessionFileContentBlock,
} from './session-files.js';

export { createSessionFileContentBlock };

/** Text form agents see for a diff line reference (Cursor / Claude). */
function fileReferenceAgentText({ path, line, short_sha, change }) {
  let text = `@${path}:${line}`;
  if (short_sha?.trim()) text += ` commit: ${short_sha.trim()}`;
  if (change === 'added' || change === 'removed') text += ` change: ${change}`;
  return text;
}

export function createFileReferenceBlock(path, line, { short_sha, change } = {}) {
  const n = Number(line);
  if (!path?.trim() || !Number.isFinite(n) || n < 1) {
    throw new Error('file_reference requires path and a positive line number');
  }
  const block = { type: 'file_reference', path: path.trim(), line: n };
  if (short_sha?.trim()) block.short_sha = short_sha.trim();
  if (change === 'added' || change === 'removed') block.change = change;
  return block;
}

/** Flatten stored or legacy user message JSON into prompt text (Pi, Cursor, steer). */
export function extractUserTextFromUserPayload(parsed) {
  if (!parsed || parsed.type !== 'user') return '';
  if (typeof parsed.content === 'string') return parsed.content;
  if (Array.isArray(parsed.content)) return expandUserContentForAgent(parsed.content);
  const content = parsed.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return expandUserContentForAgent(content);
  return '';
}

/**
 * Prepend a hidden system hint to both flattened `userText` and the in-memory
 * `payload` passed to `driver.prompt`, without mutating `parsed` or persisting to DB.
 */
export function injectHiddenHintIntoUserTurn(parsed, hint) {
  const baseText = extractUserTextFromUserPayload(parsed);
  const trimmedHint = typeof hint === 'string' ? hint.trim() : '';
  if (!trimmedHint) {
    return { userText: baseText, payload: parsed };
  }
  const userText = baseText ? `${trimmedHint}\n\n${baseText}` : trimmedHint;
  if (!parsed || typeof parsed !== 'object') {
    return { userText, payload: parsed };
  }
  if (typeof parsed.content === 'string') {
    return {
      userText,
      payload: {
        ...parsed,
        content: parsed.content ? `${trimmedHint}\n\n${parsed.content}` : trimmedHint,
      },
    };
  }
  if (Array.isArray(parsed.content)) {
    return {
      userText,
      payload: {
        ...parsed,
        content: [{ type: 'text', text: trimmedHint }, ...parsed.content],
      },
    };
  }
  if (parsed.message && typeof parsed.message === 'object') {
    if (typeof parsed.message.content === 'string') {
      return {
        userText,
        payload: {
          ...parsed,
          message: {
            ...parsed.message,
            content: parsed.message.content
              ? `${trimmedHint}\n\n${parsed.message.content}`
              : trimmedHint,
          },
        },
      };
    }
    if (Array.isArray(parsed.message.content)) {
      return {
        userText,
        payload: {
          ...parsed,
          message: {
            ...parsed.message,
            content: [{ type: 'text', text: trimmedHint }, ...parsed.message.content],
          },
        },
      };
    }
  }
  return { userText, payload: parsed };
}

export function formatSessionFilesAttachmentNotice(files) {
  const list = (Array.isArray(files) ? files : []).filter(isSessionFileContentBlock);
  if (!list.length) return '';
  const n = list.length;
  const heading =
    n === 1
      ? 'The user attached 1 file with this message. It is stored as a session file. Use ListSessionFiles and ReadSessionFile (optional copy_to to copy it into the worktree) to read it:'
      : `The user attached ${n} files with this message. They are stored as session files. Use ListSessionFiles and ReadSessionFile (optional copy_to to copy them into the worktree) to read them:`;
  const lines = list.map((file) => {
    const mime = file.mime_type || 'application/octet-stream';
    const size = formatSessionFileSize(file.size_bytes ?? 0);
    return `- ${file.filename} (session file id ${file.session_file_id}, ${mime}, ${size})`;
  });
  return `${heading}\n${lines.join('\n')}`;
}

/** Plain text for copy buttons and simple display. */
export function expandUserContentForAgent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  const sessionFiles = [];
  for (const b of content) {
    if (b.type === 'text' && b.text) parts.push(b.text);
    else if (b.type === 'file_reference') parts.push(fileReferenceAgentText(b));
    else if (isSessionFileContentBlock(b)) sessionFiles.push(b);
  }
  const notice = formatSessionFilesAttachmentNotice(sessionFiles);
  if (notice) parts.push(notice);
  return parts.join('\n\n');
}

/** Replace file_reference / session_file blocks with text for agent SDKs. */
function normalizeUserContentBlocks(content) {
  if (!Array.isArray(content)) return content;
  const sessionFiles = content.filter(isSessionFileContentBlock);
  const needsNormalize =
    sessionFiles.length > 0 || content.some((b) => b.type === 'file_reference');
  if (!needsNormalize) return content;
  const rest = [];
  for (const b of content) {
    if (b.type === 'file_reference') {
      rest.push({ type: 'text', text: fileReferenceAgentText(b) });
      continue;
    }
    if (b.type === 'session_file' || b.type === 'image' || b.type === 'document') {
      continue;
    }
    rest.push(b);
  }
  const notice = formatSessionFilesAttachmentNotice(sessionFiles);
  if (notice) rest.push({ type: 'text', text: notice });
  return rest;
}

/** Build user content from a diff-line composer draft (`@path:line` plus optional note). */
export function contentBlocksFromLineDraft(text, ref) {
  const block = createFileReferenceBlock(ref.path, ref.line, {
    short_sha: ref.short_sha,
    change: ref.change,
  });
  const refText = fileReferenceAgentText(block);
  const trimmed = (text ?? '').trim();
  if (!trimmed || trimmed === refText) return [block];
  let rest = trimmed;
  if (trimmed.startsWith(refText)) {
    rest = trimmed.slice(refText.length).replace(/^\s+/, '');
  }
  if (!rest) return [block];
  return [block, { type: 'text', text: rest }];
}

export function normalizeUserMessageForAgentSdk(parsed) {
  const content = parsed?.message?.content;
  if (!Array.isArray(content)) return parsed;
  const next = normalizeUserContentBlocks(content);
  if (next === content) return parsed;
  return {
    ...parsed,
    message: {
      ...parsed.message,
      content: next,
    },
  };
}

const USER_BLOCK_TYPES = new Set(['text', 'file_reference', 'session_file']);

/** Collapse legacy SDK user content arrays for storage (string or block list). */
export function normalizeLegacyUserContentBlocks(legacyContent) {
  if (!Array.isArray(legacyContent)) return null;
  if (legacyContent.some((b) => b.type === 'tool_result')) {
    return { legacy_tool_result_carrier: true };
  }
  const hasTypedBlocks = legacyContent.some(
    (b) => b.type === 'file_reference' || b.type === 'session_file'
  );
  if (!hasTypedBlocks) {
    return {
      content: legacyContent
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n\n'),
    };
  }
  return {
    content: legacyContent.filter((b) => USER_BLOCK_TYPES.has(b.type)),
  };
}
