/**
 * Shared constants and helpers for session file uploads and downloads
 * (user -> session and agent -> user).
 */

export const MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_READ_SESSION_FILE_BYTES = 65536; // 64 KB per MCP read call

export const SESSION_FILE_SOURCES = {
  USER: 'user',
  AGENT: 'agent',
};

const EXT_TO_MIME = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
  '.yml': 'application/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'application/x-sh; charset=utf-8',
  '.sql': 'application/sql; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Infer a sensible MIME type from a filename extension, falling back to octet-stream. */
export function inferMimeTypeFromFilename(filename) {
  const lower = String(filename ?? '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return EXT_TO_MIME[lower.slice(dot)] ?? 'application/octet-stream';
}

/**
 * Normalize an uploaded or agent-provided filename to a safe single path segment.
 * Strips directory prefixes, control characters, and collapses empty names to "file".
 */
export function sanitizeSessionFileName(rawName) {
  const normalized = String(rawName ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  if (!normalized || normalized === '.' || normalized === '..') {
    return 'file';
  }
  return normalized.slice(0, 255);
}

/** Authenticated download path for a stored `session_files` row id. */
export function sessionFileDownloadPath(fileId) {
  return `/api/session-files/${fileId}/download`;
}

/** Human-readable byte size for UI display. */
export function formatSessionFileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}
