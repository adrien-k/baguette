import { KnexService } from '@feathersjs/knex';
import { BadRequest } from 'feathers/errors';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { requireUser, scopeBySessionUser, only, disableExternal } from './hooks.js';
import { requireOwnSessionForWrite } from './shared-access.js';
import { DEFAULT_PAGINATE, SESSION_FILES_DIR } from '../../config.js';
import {
  MAX_SESSION_FILE_BYTES,
  SESSION_FILE_SOURCES,
  inferMimeTypeFromFilename,
  sanitizeSessionFileName,
  sessionFileDownloadPath,
} from '../../../shared/session-files.js';

export function sessionFileDir(sessionId) {
  return path.join(SESSION_FILES_DIR, String(sessionId));
}

export function sessionFileDiskPath(sessionId, fileSlug) {
  return path.join(sessionFileDir(sessionId), fileSlug);
}

function withDownloadUrl(row) {
  if (!row || typeof row !== 'object') return row;
  if (row.id == null) return row;
  return { ...row, download_url: sessionFileDownloadPath(row.id) };
}

function attachDownloadUrlHook(context) {
  const { result } = context;
  if (!result) return context;
  if (Array.isArray(result)) {
    context.result = result.map(withDownloadUrl);
  } else if (Array.isArray(result.data)) {
    context.result = { ...result, data: result.data.map(withDownloadUrl) };
  } else {
    context.result = withDownloadUrl(result);
  }
  return context;
}

export async function deleteAllSessionFilesForArchive(app, sessionId) {
  const db = app.get('db');
  await db('session_files').where({ session_id: sessionId }).delete();
  await fs.promises.rm(sessionFileDir(sessionId), { recursive: true, force: true }).catch(() => {});
}

class SessionFilesService extends KnexService {
  setup(app) {
    this.app = app;
  }

  async create(data, params) {
    const sessionId = Number(data.session_id);
    if (!Number.isInteger(sessionId) || sessionId < 1) {
      throw new BadRequest('session_id is required');
    }

    const filename = sanitizeSessionFileName(data.filename);
    const mimeType =
      (data.mime_type ? String(data.mime_type).trim() : '') || inferMimeTypeFromFilename(filename);
    const source =
      data.source === SESSION_FILE_SOURCES.AGENT
        ? SESSION_FILE_SOURCES.AGENT
        : SESSION_FILE_SOURCES.USER;
    const description = data.description != null ? String(data.description).trim() || null : null;
    const createdByAgentId =
      data.created_by_agent_id != null ? Number(data.created_by_agent_id) || null : null;
    const originMessageId =
      data.origin_message_id != null ? Number(data.origin_message_id) || null : null;

    let fileSlug = data.file_slug ? String(data.file_slug).trim() : '';
    let sizeBytes = data.size_bytes != null ? Number(data.size_bytes) : null;

    if (data.bytes !== undefined) {
      const buf = Buffer.isBuffer(data.bytes) ? data.bytes : Buffer.from(data.bytes);
      if (buf.length > MAX_SESSION_FILE_BYTES) {
        throw new BadRequest(
          `File exceeds maximum allowed size of ${MAX_SESSION_FILE_BYTES} bytes`
        );
      }
      fileSlug = randomUUID();
      sizeBytes = buf.length;
      const dir = sessionFileDir(sessionId);
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(sessionFileDiskPath(sessionId, fileSlug), buf);
    } else {
      if (!fileSlug) {
        throw new BadRequest('Either bytes or file_slug is required');
      }
      if (!Number.isInteger(sizeBytes) || sizeBytes < 0) {
        throw new BadRequest('size_bytes must be a non-negative integer');
      }
    }

    try {
      return await super.create(
        {
          session_id: sessionId,
          file_slug: fileSlug,
          filename,
          mime_type: mimeType,
          size_bytes: sizeBytes,
          source,
          description,
          created_by_agent_id: createdByAgentId,
          origin_message_id: originMessageId,
          created_at: new Date().toISOString(),
        },
        params
      );
    } catch (err) {
      if (data.bytes !== undefined) {
        await fs.promises
          .rm(sessionFileDiskPath(sessionId, fileSlug), { force: true })
          .catch(() => {});
      }
      throw err;
    }
  }

  async remove(id, params) {
    const removed = await super.remove(id, params);
    const rows = Array.isArray(removed) ? removed : [removed];
    for (const row of rows) {
      if (row?.session_id && row?.file_slug) {
        await fs.promises
          .rm(sessionFileDiskPath(row.session_id, row.file_slug), { force: true })
          .catch(() => {});
      }
    }
    return removed;
  }

  async patch(id, data, params) {
    const originRaw = data?.origin_message_id;
    const originMessageId = originRaw == null || originRaw === '' ? null : Number(originRaw);
    if (originMessageId != null && (!Number.isInteger(originMessageId) || originMessageId < 1)) {
      throw new BadRequest('origin_message_id must be a positive integer or null');
    }
    return super.patch(id, { origin_message_id: originMessageId }, params);
  }
}

export function registerSessionFilesService(app, pathName = 'session-files') {
  const options = {
    Model: app.get('db'),
    name: 'session_files',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  app.use(pathName, new SessionFilesService(options), {
    methods: ['find', 'get', 'create', 'patch', 'remove'],
  });
  app.service(pathName).hooks({
    before: {
      all: [requireUser, scopeBySessionUser],
      create: [
        disableExternal,
        only([
          'session_id',
          'file_slug',
          'filename',
          'mime_type',
          'size_bytes',
          'bytes',
          'source',
          'description',
          'created_by_agent_id',
          'origin_message_id',
        ]),
      ],
      patch: [disableExternal, only(['origin_message_id'])],
      remove: [requireOwnSessionForWrite],
    },
    after: {
      all: [attachDownloadUrlHook],
    },
  });
}
