import { createSessionFileContentBlock } from '@baguette/shared/session-files.js';
import { uploadSessionFile } from './uploadSessionFile.js';

/** User message `content` for text plus optional file attachments (composer / add-builder). */
export async function buildUserMessageContent(text, filesToSend = [], { sessionId } = {}) {
  const files = Array.isArray(filesToSend) ? filesToSend : [];
  if (!files.length) return text;
  if (sessionId == null) {
    throw new Error('A session is required to attach files');
  }
  const uploaded = [];
  for (const file of files) {
    uploaded.push(await uploadSessionFile(sessionId, file));
  }
  const fileBlocks = uploaded.map((row) => createSessionFileContentBlock(row));
  return text ? [{ type: 'text', text }, ...fileBlocks] : fileBlocks;
}

export function userMessageJsonFromContent(content) {
  return JSON.stringify({ type: 'user', content });
}
