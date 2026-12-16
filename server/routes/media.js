import { Router } from 'express';
import path from 'path';
import { IMAGES_DIR } from '../config.js';
import { isPublicSessionMediaFilename } from '../../shared/session-images.js';

function sendPublicMediaFile(req, res) {
  const mediaId = req.params.mediaId;
  if (!isPublicSessionMediaFilename(mediaId)) {
    return res.status(400).json({ error: 'Invalid media ID' });
  }
  const filePath = path.join(IMAGES_DIR, mediaId);
  res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Media not found' });
  });
}

/**
 * Serves stored session media with no auth so GitHub (and other unauthenticated
 * viewers) can load URLs embedded in PR descriptions.
 *
 * Canonical path: `/api/media/:mediaId`
 * Legacy path: `/api/images/:imageId` (same files; keep for existing PR bodies)
 */
export default function createMediaRoutes() {
  const router = Router();
  router.get('/api/media/:mediaId', sendPublicMediaFile);
  router.get('/api/images/:imageId', (req, res) => {
    req.params.mediaId = req.params.imageId;
    return sendPublicMediaFile(req, res);
  });
  return router;
}
