import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { asyncHandler } from '../lib/app-error-handler.js';
import { sessionFileDir, sessionFileDiskPath } from '../services/feathers/session-files.service.js';
import {
  MAX_SESSION_FILE_BYTES,
  SESSION_FILE_SOURCES,
  inferMimeTypeFromFilename,
  sanitizeSessionFileName,
} from '../../shared/session-files.js';

function contentDispositionAttachment(filename) {
  const asciiFallback =
    Array.from(filename, (ch) => {
      const code = ch.codePointAt(0);
      if (code < 0x20 || code > 0x7e || ch === '"' || ch === '\\') return '_';
      return ch;
    }).join('') || 'file';
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

async function streamRequestToTempFile(req, tempPath, maxBytes) {
  await fs.promises.mkdir(path.dirname(tempPath), { recursive: true });
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    let settled = false;
    const out = fs.createWriteStream(tempPath);

    const fail = async (err) => {
      if (settled) return;
      settled = true;
      req.unpipe(out);
      out.destroy();
      await fs.promises.rm(tempPath, { force: true }).catch(() => {});
      reject(err);
    };

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const err = new Error(`File exceeds maximum allowed size of ${maxBytes} bytes`);
        err.statusCode = 413;
        req.destroy();
        void fail(err);
      }
    });

    req.on('error', (err) => void fail(err));
    req.on('aborted', () => void fail(new Error('Upload aborted')));
    out.on('error', (err) => void fail(err));
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(totalBytes);
    });

    req.pipe(out);
  });
}

export default function createSessionFileRoutes(feathersApp, requireAuth) {
  const router = Router();
  const db = feathersApp.get('db');

  router.post(
    '/api/sessions/:sessionId/files',
    requireAuth,
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      const session =
        Number.isInteger(sessionId) && sessionId > 0
          ? await db('sessions').where({ id: sessionId }).first()
          : null;
      if (!session || !req.user || session.user_id !== req.user.id) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const contentLength = Number(req.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_SESSION_FILE_BYTES) {
        return res.status(413).json({
          error: `File exceeds maximum allowed size of ${MAX_SESSION_FILE_BYTES} bytes`,
        });
      }

      const rawFilename = req.query.filename ?? req.get('x-filename') ?? 'file';
      const filename = sanitizeSessionFileName(rawFilename);
      const rawMime =
        req.query.mimeType ??
        req.get('x-mime-type') ??
        (req.get('content-type') && req.get('content-type') !== 'application/octet-stream'
          ? req.get('content-type')
          : '');
      const mimeType = String(rawMime || '').trim() || inferMimeTypeFromFilename(filename);

      const fileSlug = randomUUID();
      const dir = sessionFileDir(sessionId);
      const tempPath = path.join(dir, `.tmp-${fileSlug}`);
      const finalPath = sessionFileDiskPath(sessionId, fileSlug);

      let sizeBytes;
      try {
        sizeBytes = await streamRequestToTempFile(req, tempPath, MAX_SESSION_FILE_BYTES);
        await fs.promises.rename(tempPath, finalPath);
      } catch (err) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        const status = err?.statusCode === 413 ? 413 : 400;
        return res.status(status).json({ error: err?.message ?? 'Upload failed' });
      }

      try {
        const created = await feathersApp.service('session-files').create(
          {
            session_id: sessionId,
            file_slug: fileSlug,
            filename,
            mime_type: mimeType,
            size_bytes: sizeBytes,
            source: SESSION_FILE_SOURCES.USER,
          },
          { provider: undefined, user: req.user }
        );
        return res.status(201).json(created);
      } catch (err) {
        await fs.promises.rm(finalPath, { force: true }).catch(() => {});
        throw err;
      }
    })
  );

  router.get(
    '/api/session-files/:fileId/download',
    requireAuth,
    asyncHandler(async (req, res) => {
      const fileId = Number(req.params.fileId);
      const row =
        Number.isInteger(fileId) && fileId > 0
          ? await db('session_files').where({ id: fileId }).first()
          : null;
      const session = row ? await db('sessions').where({ id: row.session_id }).first() : null;
      const viewer = req.user;
      const canView =
        row && session && viewer && (session.user_id === viewer.id || !!session.is_shared);
      if (!canView) {
        return res.status(404).json({ error: 'File not found' });
      }

      const filePath = sessionFileDiskPath(row.session_id, row.file_slug);
      res.set('Content-Type', row.mime_type || 'application/octet-stream');
      res.set('Content-Disposition', contentDispositionAttachment(row.filename));
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'private, max-age=60');
      if (row.size_bytes != null) {
        res.set('Content-Length', String(row.size_bytes));
      }

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).json({ error: 'File not found' });
      });
      stream.pipe(res);
    })
  );

  return router;
}
