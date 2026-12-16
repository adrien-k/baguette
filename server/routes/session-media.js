import { Router } from 'express';
import path from 'path';
import { asyncHandler } from '../lib/app-error-handler.js';
import { IMAGES_DIR } from '../config.js';
import { sessionImageFileName } from '../../shared/session-images.js';

async function sendSessionMediaFile(req, res, db) {
  const dbRow = Number(req.params.mediaId);
  const row =
    Number.isInteger(dbRow) && dbRow > 0
      ? await db('session_images').where({ id: dbRow }).first()
      : null;
  const session = row ? await db('sessions').where({ id: row.session_id }).first() : null;
  const viewer = req.user;
  const canView =
    row && session && viewer && (session.user_id === viewer.id || !!session.is_shared);
  if (!canView) {
    return res.status(404).json({ error: 'Media not found' });
  }

  const filePath = path.join(IMAGES_DIR, sessionImageFileName(row.image_slug, row.file_ext));
  res.sendFile(
    filePath,
    {
      headers: {
        'Content-Type': row.media_type,
        'Cache-Control': 'private, max-age=60',
      },
    },
    (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Media not found' });
    }
  );
}

/**
 * Serves stored session media to signed-in viewers. Authenticated and
 * session-scoped: chat / Details / Files render from this route.
 *
 * Canonical path: `/api/session-media/:mediaId/file`
 * Legacy path: `/api/session-images/:imageId/file`
 */
export default function createSessionMediaRoutes(feathersApp, requireAuth) {
  const router = Router();
  const db = feathersApp.get('db');

  const handler = asyncHandler(async (req, res) => sendSessionMediaFile(req, res, db));

  router.get('/api/session-media/:mediaId/file', requireAuth, handler);
  router.get('/api/session-images/:imageId/file', requireAuth, (req, res, next) => {
    req.params.mediaId = req.params.imageId;
    return handler(req, res, next);
  });

  return router;
}
