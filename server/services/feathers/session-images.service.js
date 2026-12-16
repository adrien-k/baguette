import { KnexService } from '@feathersjs/knex';
import { BadRequest } from 'feathers/errors';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { requireUser, scopeBySessionUser, only, disableExternal } from './hooks.js';
import { requireOwnSessionForWrite } from './shared-access.js';
import {
  DEFAULT_PAGINATE,
  GITHUB_ENABLE_IMAGE_ATTACH,
  IMAGES_DIR,
  PUBLIC_HOST,
} from '../../config.js';
import {
  SESSION_MEDIA_TYPES,
  MAX_SESSION_MEDIA_BYTES,
  bodyReferencesSessionMedia,
  findSessionImagePlaceholders,
  isSessionVideoMediaType,
  publicSessionImageUrl,
  sessionImageFileName,
} from '../../../shared/session-images.js';
import { uploadImageAsset } from '../../lib/image-asset-upload.js';
import { getPublicStorageConfig } from '../../lib/public-storage-config.js';
import {
  isPublicStorageConfigured,
  createUnguessableObjectKey,
  objectKeyFromPublicUrl,
  publicObjectUrl,
  uploadPublicObject,
  deletePublicObject,
} from '../../lib/public-object-storage.js';
import logger from '../../logger.js';

const GROOM_MIN_AGE_MS = 60 * 60 * 1000;

function normalizeAltText(raw, mediaType) {
  const fallback = isSessionVideoMediaType(mediaType) ? 'video' : 'screenshot';
  return (
    String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500) || fallback
  );
}

/** Public image URL for a stored row (the non-attach publish path). */
function publicImageUrl(row) {
  return publicSessionImageUrl(row, PUBLIC_HOST);
}

function storedObjectKey(row, storageConfig) {
  if (row.object_key) return row.object_key;
  return objectKeyFromPublicUrl(storageConfig?.public_base_url, row.public_url);
}

async function deleteSessionImageAssets(app, row, storageConfig) {
  const key = isPublicStorageConfigured(storageConfig) ? storedObjectKey(row, storageConfig) : null;
  if (key) {
    try {
      await deletePublicObject({ config: storageConfig, key });
    } catch (err) {
      logger.warn(
        { err: err?.message, session_id: row.session_id, image_slug: row.image_slug },
        'Failed to delete public object for session image'
      );
    }
  }
  const localPath = path.join(IMAGES_DIR, sessionImageFileName(row.image_slug, row.file_ext));
  await fs.promises.rm(localPath, { force: true }).catch(() => {});
}

function findAssistantMessageImagePlaceholders(messageJson) {
  let parsed;
  try {
    parsed = JSON.parse(messageJson);
  } catch {
    return [];
  }
  const slugs = [];
  for (const block of parsed?.blocks ?? []) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      slugs.push(...findSessionImagePlaceholders(block.text));
    }
  }
  return slugs;
}

export async function groomSessionImages(app, sessionId = null) {
  const db = app.get('db');
  const storageConfig = await getPublicStorageConfig(db);
  let deleted = 0;
  const sessionQuery = db('sessions').select('id', 'pr_description');
  if (sessionId != null) {
    sessionQuery.where({ id: sessionId });
  }
  const sessions = await sessionQuery;
  const nowMs = Date.now();

  for (const session of sessions) {
    const referenced = new Set(findSessionImagePlaceholders(session.pr_description));
    const messageRows = await db('session_messages')
      .where({ session_id: session.id, type: 'assistant' })
      .where(function likeMediaPlaceholder() {
        this.where('message_json', 'like', '%{{image:%').orWhere(
          'message_json',
          'like',
          '%{{media:%'
        );
      })
      .select('message_json');
    for (const msg of messageRows) {
      for (const slug of findAssistantMessageImagePlaceholders(msg.message_json)) {
        referenced.add(slug);
      }
    }
    const rows = await db('session_images').where({ session_id: session.id });
    for (const row of rows) {
      if (referenced.has(row.image_slug)) continue;
      const createdMs = new Date(row.created_at).getTime();
      if (Number.isNaN(createdMs) || nowMs - createdMs < GROOM_MIN_AGE_MS) continue;
      await deleteSessionImageAssets(app, row, storageConfig);
      await db('session_images').where({ id: row.id }).delete();
      deleted += 1;
    }
  }
  return deleted;
}

export async function deleteAllSessionImagesForArchive(app, sessionId) {
  const db = app.get('db');
  const storageConfig = await getPublicStorageConfig(db);
  const rows = await db('session_images').where({ session_id: sessionId });
  for (const row of rows) {
    await deleteSessionImageAssets(app, row, storageConfig);
    await db('session_images').where({ id: row.id }).delete();
  }
}

class SessionImagesService extends KnexService {
  setup(app) {
    this.app = app;
  }

  /**
   * Stores an uploaded image: copies the bytes into IMAGES_DIR under a new
   * unique slug and records the row (`github_url` stays null until the image
   * is attached to the session PR during a push).
   */
  async create(data, params) {
    const fileExt = SESSION_MEDIA_TYPES[data.media_type];
    if (!fileExt) {
      throw new BadRequest('Unsupported media type');
    }
    const bytes = data.bytes;
    if (!Buffer.isBuffer(bytes)) throw new BadRequest('Media bytes are required');
    if (bytes.length === 0) throw new BadRequest('File is empty');
    if (bytes.length > MAX_SESSION_MEDIA_BYTES) {
      throw new BadRequest(
        `File is too large (${(bytes.length / 1024 / 1024).toFixed(1)} MB, max 64 MB)`
      );
    }
    if (data.session_id == null) throw new BadRequest('session_id is required');

    const imageSlug = randomUUID();
    const fileName = sessionImageFileName(imageSlug, fileExt);
    const absolutePath = path.join(IMAGES_DIR, fileName);
    await fs.promises.writeFile(absolutePath, bytes);
    try {
      return await super.create(
        {
          session_id: data.session_id,
          image_slug: imageSlug,
          file_ext: fileExt,
          media_type: data.media_type,
          alt_text: normalizeAltText(data.alt_text, data.media_type),
          github_url: null,
          public_url: null,
          created_at: new Date().toISOString(),
        },
        params
      );
    } catch (err) {
      await fs.promises.rm(absolutePath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async remove(id, params) {
    const removed = await super.remove(id, params);
    const storageConfig = await getPublicStorageConfig(this.app.get('db'));
    const rows = Array.isArray(removed) ? removed : [removed];
    for (const row of rows) {
      if (row) await deleteSessionImageAssets(this.app, row, storageConfig);
    }
    return removed;
  }

  /**
   * Push-time resolution for the images a PR body references through
   * `{{image:<slug>}}` placeholders.
   *
   * With `attachImages` (GITHUB_ENABLE_IMAGE_ATTACH), images are attached to
   * the PR via the GitHub attachments API and the hosted asset URL is cached
   * on their rows. Otherwise each placeholder resolves to the public image
   * URL without touching GitHub. Both modes report a slug → url map for body
   * interpolation plus every failure that left a placeholder behind.
   * Internal only: called by the sessions service while syncing the PR body.
   */
  async resolveForPush(data) {
    const {
      session,
      bodyWithPlaceholders,
      existingPrBody = '',
      attachImages = GITHUB_ENABLE_IMAGE_ATTACH,
    } = data;
    const internal = { user: { id: session.user_id }, provider: undefined };
    const rows = await this.find({
      query: { session_id: session.id, $limit: 500 },
      paginate: false,
      user: internal.user,
    });

    const storageConfig = await getPublicStorageConfig(this.app.get('db'));
    const usePublicStorage = isPublicStorageConfigured(storageConfig);

    const resolved = {};
    const failures = [];
    for (const row of rows) {
      if (!bodyReferencesSessionMedia(bodyWithPlaceholders, row.image_slug)) continue;

      if (usePublicStorage) {
        const publishedUrl = row.object_key
          ? publicObjectUrl(storageConfig.public_base_url, row.object_key)
          : null;
        if (
          publishedUrl &&
          row.public_url === publishedUrl &&
          existingPrBody.includes(publishedUrl)
        ) {
          resolved[row.image_slug] = {
            url: publishedUrl,
            alt_text: row.alt_text,
            media_type: row.media_type,
          };
          continue;
        }
        try {
          const key = row.object_key || createUnguessableObjectKey(row.file_ext);
          const imageFilePath = path.join(
            IMAGES_DIR,
            sessionImageFileName(row.image_slug, row.file_ext)
          );
          const body = await fs.promises.readFile(imageFilePath);
          await uploadPublicObject({
            config: storageConfig,
            key,
            body,
            mediaType: row.media_type,
          });
          const url = publicObjectUrl(storageConfig.public_base_url, key);
          await super.patch(row.id, { public_url: url, object_key: key }, internal);
          const previousKey = objectKeyFromPublicUrl(storageConfig.public_base_url, row.public_url);
          if (previousKey && previousKey !== key) {
            await deletePublicObject({ config: storageConfig, key: previousKey }).catch((err) => {
              logger.warn(
                { err: err?.message, image_slug: row.image_slug },
                'Failed to delete the previous public object after re-keying'
              );
            });
          }
          resolved[row.image_slug] = { url, alt_text: row.alt_text, media_type: row.media_type };
        } catch (err) {
          failures.push({ image_slug: row.image_slug, message: err?.message ?? String(err) });
        }
        continue;
      }

      if (!attachImages) {
        resolved[row.image_slug] = {
          url: publicImageUrl(row),
          alt_text: row.alt_text,
          media_type: row.media_type,
        };
        continue;
      }
      if (row.github_url && existingPrBody.includes(row.github_url)) {
        resolved[row.image_slug] = {
          url: row.github_url,
          alt_text: row.alt_text,
          media_type: row.media_type,
        };
        continue;
      }
      try {
        const { url } = await uploadImageAsset({
          repoFullName: session.repo_full_name,
          token: data.token,
          imageFilePath: path.join(IMAGES_DIR, sessionImageFileName(row.image_slug, row.file_ext)),
          mediaType: row.media_type,
        });
        await super.patch(row.id, { github_url: url }, internal);
        resolved[row.image_slug] = { url, alt_text: row.alt_text, media_type: row.media_type };
      } catch (err) {
        failures.push({ image_slug: row.image_slug, message: err?.message ?? String(err) });
      }
    }
    const referenced = findSessionImagePlaceholders(bodyWithPlaceholders);
    const missing = referenced.filter(
      (imageSlug) => !rows.some((row) => row.image_slug === imageSlug) && !resolved[imageSlug]
    );
    for (const imageSlug of missing) {
      failures.push({
        image_slug: imageSlug,
        message: 'no session image with this id was uploaded',
      });
    }
    return { resolved, failures };
  }
}

export function registerSessionImagesService(app, path = 'session-images') {
  const options = {
    Model: app.get('db'),
    name: 'session_images',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  app.use(path, new SessionImagesService(options), {
    methods: ['find', 'get', 'create', 'remove', 'resolveForPush'],
  });
  app.service(path).hooks({
    before: {
      all: [requireUser, scopeBySessionUser],
      create: [requireOwnSessionForWrite, only(['session_id', 'media_type', 'bytes', 'alt_text'])],
      remove: [requireOwnSessionForWrite],
      resolveForPush: [disableExternal],
    },
  });
}
