import { BadRequest } from 'feathers/errors';
import {
  MAX_SESSION_FILE_BYTES,
  createSessionFileContentBlock,
  inferMimeTypeFromFilename,
  sanitizeSessionFileName,
} from '../../shared/session-files.js';

function bufferFromBase64(data) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data !== 'string' || !data) return null;
  try {
    return Buffer.from(data, 'base64');
  } catch {
    return null;
  }
}

/**
 * Turn a client `initial_files` item (upload payload or legacy Claude block)
 * into bytes plus a display name.
 */
export function decodeInitialFileToBytes(file) {
  if (!file || typeof file !== 'object') return null;

  if (typeof file.filename === 'string' && file.data != null) {
    const bytes = bufferFromBase64(file.data);
    if (!bytes) return null;
    const filename = sanitizeSessionFileName(file.filename);
    const mimeType =
      (file.mime_type ? String(file.mime_type).trim() : '') || inferMimeTypeFromFilename(filename);
    return { filename, mime_type: mimeType, bytes };
  }

  if ((file.type === 'image' || file.type === 'document') && file.source?.data) {
    const bytes = bufferFromBase64(file.source.data);
    if (!bytes) return null;
    const mimeType = String(file.source.media_type || '').trim() || 'application/octet-stream';
    const fallback = file.type === 'document' ? 'document.pdf' : 'image';
    const filename = sanitizeSessionFileName(file.name || fallback);
    return { filename, mime_type: mimeType, bytes };
  }

  if (file.type === 'text' && typeof file.text === 'string') {
    const heading = file.text.match(/^--- (.+?) ---\n/);
    const filename = sanitizeSessionFileName(heading?.[1] || file.name || 'attachment.txt');
    const body = heading ? file.text.slice(heading[0].length) : file.text;
    return {
      filename,
      mime_type: inferMimeTypeFromFilename(filename),
      bytes: Buffer.from(body, 'utf8'),
    };
  }

  return null;
}

export async function persistDecodedSessionFile(app, { sessionId, decoded, user }) {
  if (decoded.bytes.length > MAX_SESSION_FILE_BYTES) {
    throw new BadRequest(`File exceeds maximum allowed size of ${MAX_SESSION_FILE_BYTES} bytes`);
  }
  return app.service('session-files').create(
    {
      session_id: sessionId,
      filename: decoded.filename,
      mime_type: decoded.mime_type,
      bytes: decoded.bytes,
      source: 'user',
    },
    { provider: undefined, user }
  );
}

/** Persist chat/initial-prompt attachments as session files; return content blocks. */
export async function persistInitialFilesAsSessionFiles(app, sessionId, initialFiles, user) {
  const files = Array.isArray(initialFiles) ? initialFiles : [];
  const blocks = [];
  for (const file of files) {
    const decoded = decodeInitialFileToBytes(file);
    if (!decoded) continue;
    const row = await persistDecodedSessionFile(app, { sessionId, decoded, user });
    blocks.push(createSessionFileContentBlock(row));
  }
  return blocks;
}

export async function linkSessionFilesToOriginMessage(
  app,
  { sessionId, messageId, fileIds, user }
) {
  const ids = (Array.isArray(fileIds) ? fileIds : []).filter(
    (id) => Number.isInteger(id) && id > 0
  );
  if (!ids.length || messageId == null) return;
  for (const fileId of ids) {
    try {
      const row = await app.service('session-files').get(fileId, { provider: undefined, user });
      if (!row || Number(row.session_id) !== Number(sessionId)) continue;
      if (row.origin_message_id != null && Number(row.origin_message_id) !== Number(messageId)) {
        continue;
      }
      if (Number(row.origin_message_id) === Number(messageId)) continue;
      await app
        .service('session-files')
        .patch(fileId, { origin_message_id: messageId }, { provider: undefined, user });
    } catch {
      // Skip missing or unlinkable files so later ids on the same message still link.
    }
  }
}
