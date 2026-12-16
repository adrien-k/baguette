import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { ok, fail } from '../lib/result.js';
import {
  MAX_READ_SESSION_FILE_BYTES,
  MAX_SESSION_FILE_BYTES,
  SESSION_FILE_SOURCES,
  inferMimeTypeFromFilename,
  sanitizeSessionFileName,
  sessionFileDownloadPath,
} from '../../../../shared/session-files.js';
import { sessionFileDiskPath } from '../../session-home.js';
import { agentWorktreeCwd } from '../../subagent-worktree.js';
import { ensureGlobalAgentWorkspace } from '../../global-agent-workspace.js';
import { isGlobalSession } from '../../../../shared/session-scope.js';
import { REPOS_DIR } from '../../../config.js';

function formatFileSummary(row) {
  return {
    id: row.id,
    filename: row.filename,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    source: row.source,
    description: row.description ?? null,
    origin_message_id: row.origin_message_id ?? null,
    download_url: sessionFileDownloadPath(row.id),
    created_at: row.created_at,
  };
}

function resolveSessionWorkspaceRoot(session, callerAgent) {
  if (isGlobalSession(session)) {
    return path.resolve(ensureGlobalAgentWorkspace(session));
  }
  const cwd = agentWorktreeCwd(session, callerAgent);
  if (!cwd) return null;
  const resolved = path.resolve(cwd);
  if (resolved === path.resolve(REPOS_DIR)) return null;
  return resolved;
}

function resolvePathInWorktree(worktreeRoot, relPath) {
  if (!worktreeRoot) return { error: 'Worktree path is not available in this session.' };
  const root = path.resolve(worktreeRoot);
  const abs = path.resolve(root, relPath);
  if (!abs.startsWith(root + path.sep)) {
    return { error: 'Path must be strictly within the session worktree.' };
  }
  return { abs };
}

async function resolveSessionFileRow(db, sessionId, { file_id, filename }) {
  if (file_id != null) {
    const row = await db('session_files').where({ id: file_id, session_id: sessionId }).first();
    return row ?? null;
  }
  if (filename) {
    const row = await db('session_files')
      .where({ session_id: sessionId, filename: sanitizeSessionFileName(filename) })
      .orderBy('id', 'desc')
      .first();
    return row ?? null;
  }
  return null;
}

export function createListSessionFilesTool(ctx) {
  const { getSession, db } = ctx;
  return {
    name: 'ListSessionFiles',
    description:
      'List files uploaded by the user or saved by an agent in this session. ' +
      'Returns id, filename, mime_type, size_bytes, source ("user" or "agent"), description, origin_message_id, and download_url.',
    schema: {
      source: z
        .enum([SESSION_FILE_SOURCES.USER, SESSION_FILE_SOURCES.AGENT])
        .optional()
        .describe('Optional filter: "user" (uploaded by user) or "agent" (saved for download)'),
    },
    handler: async ({ source }) => {
      const session = await getSession();
      const query = db('session_files')
        .where({ session_id: session.id })
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc');
      if (source) query.andWhere({ source });
      const rows = await query;
      return ok({ files: rows.map(formatFileSummary) });
    },
  };
}

export function createReadSessionFileTool(ctx) {
  const { getSession, db, callerAgent } = ctx;
  return {
    name: 'ReadSessionFile',
    description:
      'Read a file uploaded to this session (or saved earlier) by file_id or filename. ' +
      'Reads up to 64 KB per call (use start_byte/end_byte for larger files), or pass copy_to ' +
      '(repo sessions only) to copy the file directly into the worktree so local scripts or tools can process it.',
    schema: {
      file_id: z.number().int().positive().optional().describe('File ID from ListSessionFiles'),
      filename: z.string().optional().describe('Exact filename (used when file_id is omitted)'),
      start_byte: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('0-based start byte offset for inline reads (default 0)'),
      end_byte: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Inclusive end byte offset (capped at 64 KB per call)'),
      encoding: z
        .enum(['utf8', 'base64'])
        .optional()
        .describe('Output encoding for inline reads (default "utf8")'),
      copy_to: z
        .string()
        .optional()
        .describe(
          'Repo sessions only: relative path inside the worktree to copy this file to instead of returning contents inline'
        ),
    },
    handler: async ({ file_id, filename, start_byte, end_byte, encoding = 'utf8', copy_to }) => {
      if (file_id == null && !filename) {
        return fail('Provide either file_id or filename.');
      }
      const session = await getSession();
      const row = await resolveSessionFileRow(db, session.id, { file_id, filename });
      if (!row) {
        return fail('Session file not found.');
      }

      const diskPath = sessionFileDiskPath(session, row.file_slug);
      if (!diskPath) {
        return fail('Stored file is missing from disk.');
      }

      if (copy_to) {
        const workspaceRoot = resolveSessionWorkspaceRoot(session, callerAgent);
        const resolved = resolvePathInWorktree(workspaceRoot, copy_to);
        if (resolved.error) return fail(resolved.error);
        try {
          await fs.promises.mkdir(path.dirname(resolved.abs), { recursive: true });
          await fs.promises.copyFile(diskPath, resolved.abs);
        } catch (err) {
          return fail(`Failed to copy session file: ${err?.message ?? err}`);
        }
        return ok({
          file_id: row.id,
          filename: row.filename,
          copied_to: copy_to,
          size_bytes: row.size_bytes,
          mime_type: row.mime_type,
        });
      }

      let stat;
      try {
        stat = await fs.promises.stat(diskPath);
      } catch {
        return fail('Stored file is missing from disk.');
      }

      const totalBytes = stat.size;
      const startByte = Math.min(Math.max(0, start_byte ?? 0), totalBytes);
      if (totalBytes === 0 || startByte >= totalBytes) {
        return ok({
          file_id: row.id,
          filename: row.filename,
          mime_type: row.mime_type,
          total_bytes: totalBytes,
          start_byte: startByte,
          end_byte: startByte,
          has_more: false,
          encoding,
          content: '',
        });
      }

      const requestedEnd =
        end_byte != null
          ? Math.min(totalBytes - 1, end_byte)
          : Math.min(totalBytes - 1, startByte + MAX_READ_SESSION_FILE_BYTES - 1);
      const clampedEnd = Math.min(requestedEnd, startByte + MAX_READ_SESSION_FILE_BYTES - 1);
      const length = Math.max(0, clampedEnd - startByte + 1);

      const buf = Buffer.alloc(length);
      const handle = await fs.promises.open(diskPath, 'r');
      try {
        await handle.read(buf, 0, length, startByte);
      } finally {
        await handle.close();
      }

      return ok({
        file_id: row.id,
        filename: row.filename,
        mime_type: row.mime_type,
        total_bytes: totalBytes,
        start_byte: startByte,
        end_byte: startByte + length - 1,
        has_more: startByte + length < totalBytes,
        encoding,
        content: buf.toString(encoding),
      });
    },
  };
}

export function createSaveSessionFileTool(ctx) {
  const { getSession, app, callerAgent } = ctx;
  return {
    name: 'SaveSessionFile',
    description:
      'Save a file in this session so the user can download it from the Files tab and chat. ' +
      'Provide either file_path (relative to the worktree root, for repo sessions), content (UTF-8 text), ' +
      'or base64 (binary data). Works in both repo and global sessions.',
    schema: {
      filename: z
        .string()
        .optional()
        .describe(
          'Download filename (required for content/base64; defaults to basename of file_path)'
        ),
      file_path: z
        .string()
        .optional()
        .describe('Repo sessions only: path to the file relative to the worktree root'),
      content: z.string().optional().describe('UTF-8 text content for the file'),
      base64: z.string().optional().describe('Base64-encoded binary content for the file'),
      mime_type: z
        .string()
        .optional()
        .describe('Optional MIME type (inferred from filename extension if omitted)'),
      description: z
        .string()
        .optional()
        .describe('Optional short description of the file shown to the user'),
    },
    handler: async ({ filename, file_path, content, base64, mime_type, description }) => {
      const sourceCount = [file_path != null, content != null, base64 != null].filter(
        Boolean
      ).length;
      if (sourceCount !== 1) {
        return fail('Provide exactly one of file_path, content, or base64.');
      }

      const session = await getSession();
      let bytes;
      let resolvedName = filename;

      if (file_path != null) {
        const workspaceRoot = resolveSessionWorkspaceRoot(session, callerAgent);
        const resolved = resolvePathInWorktree(workspaceRoot, file_path);
        if (resolved.error) return fail(resolved.error);
        let stat;
        try {
          stat = await fs.promises.stat(resolved.abs);
        } catch {
          return fail(`Could not read file: ${file_path}`);
        }
        if (!stat.isFile()) {
          return fail(`Not a regular file: ${file_path}`);
        }
        if (stat.size > MAX_SESSION_FILE_BYTES) {
          return fail(
            `File is too large (${(stat.size / 1024 / 1024).toFixed(1)} MB, max ${MAX_SESSION_FILE_BYTES / 1024 / 1024} MB).`
          );
        }
        bytes = await fs.promises.readFile(resolved.abs);
        if (!resolvedName) resolvedName = path.basename(resolved.abs);
      } else {
        if (!resolvedName || !String(resolvedName).trim()) {
          return fail('filename is required when providing content or base64.');
        }
        bytes = content != null ? Buffer.from(content, 'utf8') : Buffer.from(base64, 'base64');
        if (bytes.length > MAX_SESSION_FILE_BYTES) {
          return fail(
            `File is too large (${(bytes.length / 1024 / 1024).toFixed(1)} MB, max ${MAX_SESSION_FILE_BYTES / 1024 / 1024} MB).`
          );
        }
      }

      const safeName = sanitizeSessionFileName(resolvedName);
      const resolvedMime =
        (mime_type ? String(mime_type).trim() : '') || inferMimeTypeFromFilename(safeName);

      try {
        const row = await app.service('session-files').create(
          {
            session_id: session.id,
            filename: safeName,
            mime_type: resolvedMime,
            bytes,
            source: SESSION_FILE_SOURCES.AGENT,
            description: description ?? null,
            created_by_agent_id: callerAgent?.id ?? null,
          },
          { provider: undefined, user: { id: session.user_id } }
        );
        return ok({ file: formatFileSummary(row) });
      } catch (err) {
        return fail(`Could not save session file: ${err?.message ?? err}`);
      }
    },
  };
}

export function createDeleteSessionFileTool(ctx) {
  const { getSession, app, db } = ctx;
  return {
    name: 'DeleteSessionFile',
    description: 'Delete a file from this session by file_id.',
    schema: {
      file_id: z.number().int().positive().describe('File ID from ListSessionFiles'),
    },
    handler: async ({ file_id }) => {
      const session = await getSession();
      const row = await db('session_files').where({ id: file_id, session_id: session.id }).first();
      if (!row) {
        return fail('Session file not found.');
      }
      await app
        .service('session-files')
        .remove(row.id, { provider: undefined, user: { id: session.user_id } });
      return ok({ deleted_id: row.id, filename: row.filename });
    },
  };
}
