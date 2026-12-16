import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { createUserSession } from '../../lib/session-cookie.js';
import { createFeathersApp, cookieAuthMiddleware } from '../../feathers.js';
import { registerSessionFilesService } from '../../services/feathers/session-files.service.js';
import { registerSessionsService } from '../../services/feathers/sessions.service.js';
import { registerUsersService } from '../../services/feathers/users.service.js';

const COOKIE_SECRET = 'test-cookie-secret';

const filesDirCfg = vi.hoisted(() => ({ dataDir: '', filesDir: '' }));

vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  filesDirCfg.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-session-file-route-'));
  filesDirCfg.filesDir = path.join(filesDirCfg.dataDir, 'session-files');
  fs.mkdirSync(filesDirCfg.filesDir, { recursive: true });
  return {
    ...actual,
    DATA_DIR: filesDirCfg.dataDir,
    SESSION_FILES_DIR: filesDirCfg.filesDir,
    ENCRYPTION_KEY: 'test-cookie-secret',
    resolveDataDirRelativePath: (p) => {
      if (p == null || p === '') return p;
      if (path.isAbsolute(p)) return path.resolve(p);
      return path.join(filesDirCfg.dataDir, p);
    },
  };
});

const dbMock = vi.hoisted(() => ({ current: null }));
function dbFacade(table) {
  return dbMock.current(table);
}
dbFacade.transaction = (...args) => dbMock.current.transaction(...args);
dbFacade.raw = (...args) => dbMock.current.raw(...args);
dbFacade.fn = { now: (...args) => dbMock.current.fn.now(...args) };
vi.mock('../../db.js', () => ({ default: dbFacade }));

import createSessionFileRoutes from '../session-files.js';
import { createRequireAuth } from '../../middleware/auth.js';

const db = createTestDb();

describe('session-files routes', () => {
  let server;
  let baseUrl;
  let ownerId;
  let otherId;
  let sessionId;
  let sharedSessionId;

  async function signedCookie(userId) {
    const { cookieValue } = await createUserSession(db, userId);
    return `baguette_session=${encodeURIComponent(cookieValue)}`;
  }

  beforeAll(async () => {
    dbMock.current = db;

    const feathersApp = createFeathersApp();
    feathersApp.set('db', db);
    registerUsersService(feathersApp);
    registerSessionsService(feathersApp);
    registerSessionFilesService(feathersApp);

    const app = express();
    app.use(cookieParser(COOKIE_SECRET));
    app.use(cookieAuthMiddleware(feathersApp));
    app.use(createSessionFileRoutes(feathersApp, createRequireAuth()));

    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(filesDirCfg.dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db('session_files').del();
    await db('sessions').del();
    await db('users').del();

    [ownerId] = await db('users').insert({
      username: 'owner',
      status: 'approved',
      created_at: new Date().toISOString(),
    });
    [otherId] = await db('users').insert({
      username: 'other',
      status: 'approved',
      created_at: new Date().toISOString(),
    });
    sessionId = await insertTestSession(db, {
      user_id: ownerId,
      label: 'Private',
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'test',
    });
    sharedSessionId = await insertTestSession(db, {
      user_id: ownerId,
      label: 'Shared',
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'test',
      is_shared: 1,
    });
  });

  it('uploads a file and downloads it with sanitized filename', async () => {
    const uploadRes = await fetch(
      `${baseUrl}/api/sessions/${sessionId}/files?filename=${encodeURIComponent('../../evil/report.csv')}`,
      {
        method: 'POST',
        headers: {
          Cookie: await signedCookie(ownerId),
          'Content-Type': 'application/octet-stream',
          'X-Mime-Type': 'text/csv',
        },
        body: 'col1,col2\n1,2\n',
      }
    );

    expect(uploadRes.status).toBe(201);
    const created = await uploadRes.json();
    expect(created.filename).toBe('report.csv');
    expect(created.mime_type).toBe('text/csv');
    expect(created.size_bytes).toBe(14);
    expect(created.source).toBe('user');
    expect(created.download_url).toBe(`/api/session-files/${created.id}/download`);

    const dlRes = await fetch(`${baseUrl}${created.download_url}`, {
      headers: { Cookie: await signedCookie(ownerId) },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('filename="report.csv"');
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await dlRes.text()).toBe('col1,col2\n1,2\n');
  });

  it('rejects unauthenticated and non-owner uploads, allows shared downloads', async () => {
    const unauth = await fetch(`${baseUrl}/api/sessions/${sessionId}/files?filename=a.txt`, {
      method: 'POST',
      body: 'hi',
    });
    expect(unauth.status).toBe(401);

    const nonOwner = await fetch(
      `${baseUrl}/api/sessions/${sharedSessionId}/files?filename=a.txt`,
      {
        method: 'POST',
        headers: { Cookie: await signedCookie(otherId) },
        body: 'hi',
      }
    );
    expect(nonOwner.status).toBe(404);

    const ownerUpload = await fetch(
      `${baseUrl}/api/sessions/${sharedSessionId}/files?filename=shared.txt`,
      {
        method: 'POST',
        headers: { Cookie: await signedCookie(ownerId) },
        body: 'shared-content',
      }
    );
    expect(ownerUpload.status).toBe(201);
    const created = await ownerUpload.json();

    const sharedDownload = await fetch(`${baseUrl}${created.download_url}`, {
      headers: { Cookie: await signedCookie(otherId) },
    });
    expect(sharedDownload.status).toBe(200);
    expect(await sharedDownload.text()).toBe('shared-content');

    // Private session file is not readable by otherId
    const privUpload = await fetch(`${baseUrl}/api/sessions/${sessionId}/files?filename=priv.txt`, {
      method: 'POST',
      headers: { Cookie: await signedCookie(ownerId) },
      body: 'secret',
    });
    const privCreated = await privUpload.json();
    const denied = await fetch(`${baseUrl}${privCreated.download_url}`, {
      headers: { Cookie: await signedCookie(otherId) },
    });
    expect(denied.status).toBe(404);
  });

  it('rejects oversized uploads based on content-length', async () => {
    const ownerCookie = await signedCookie(ownerId);
    const status = await new Promise((resolve, reject) => {
      const url = new URL(`${baseUrl}/api/sessions/${sessionId}/files?filename=huge.bin`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: 'POST',
          headers: {
            Cookie: ownerCookie,
            'Content-Length': String(60 * 1024 * 1024),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(413);
  });

  it('downloads files with non-ASCII filenames using an ASCII fallback header', async () => {
    const uploadRes = await fetch(
      `${baseUrl}/api/sessions/${sessionId}/files?filename=${encodeURIComponent('файл.txt')}`,
      {
        method: 'POST',
        headers: { Cookie: await signedCookie(ownerId) },
        body: 'utf8-content',
      }
    );
    expect(uploadRes.status).toBe(201);
    const created = await uploadRes.json();
    expect(created.filename).toBe('файл.txt');

    const dlRes = await fetch(`${baseUrl}${created.download_url}`, {
      headers: { Cookie: await signedCookie(ownerId) },
    });
    expect(dlRes.status).toBe(200);
    const cd = dlRes.headers.get('content-disposition');
    expect(cd).toContain('filename="____.txt"');
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent('файл.txt')}`);
    expect(await dlRes.text()).toBe('utf8-content');
  });
});
