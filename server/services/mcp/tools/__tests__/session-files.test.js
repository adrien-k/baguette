import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTestDb, insertTestSession } from '../../../../test-utils/db.js';
import { createFeathersApp } from '../../../../feathers.js';
import { registerSessionFilesService } from '../../../feathers/session-files.service.js';
import { registerSessionsService } from '../../../feathers/sessions.service.js';

const filesDirCfg = vi.hoisted(() => ({ dataDir: '', filesDir: '', reposDir: '' }));

vi.mock('../../../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  filesDirCfg.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-session-data-mcp-'));
  filesDirCfg.filesDir = path.join(filesDirCfg.dataDir, 'session-files');
  filesDirCfg.reposDir = path.join(filesDirCfg.dataDir, 'repos');
  fs.mkdirSync(filesDirCfg.filesDir, { recursive: true });
  fs.mkdirSync(filesDirCfg.reposDir, { recursive: true });
  return {
    ...actual,
    DATA_DIR: filesDirCfg.dataDir,
    SESSION_FILES_DIR: filesDirCfg.filesDir,
    REPOS_DIR: filesDirCfg.reposDir,
    resolveDataDirRelativePath: (p) => {
      if (p == null || p === '') return p;
      if (path.isAbsolute(p)) return path.resolve(p);
      return path.join(filesDirCfg.dataDir, p);
    },
  };
});

import {
  createDeleteSessionFileTool,
  createListSessionFilesTool,
  createReadSessionFileTool,
  createSaveSessionFileTool,
} from '../session-files.js';

function payload(result) {
  return JSON.parse(result.content[0].text);
}

describe('SessionFiles MCP tools', () => {
  const db = createTestDb();
  let app;
  let worktree;
  let userId;
  let sessionId;
  let globalSessionId;

  beforeAll(async () => {
    app = createFeathersApp();
    app.set('db', db);
    registerSessionsService(app);
    registerSessionFilesService(app);
  });

  afterAll(async () => {
    fs.rmSync(filesDirCfg.dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-worktree-files-'));
    await db('session_files').del();
    await db('sessions').del();
    await db('users').del();

    [userId] = await db('users').insert({
      username: 'u1',
      status: 'approved',
      created_at: new Date().toISOString(),
    });
    sessionId = await insertTestSession(db, {
      user_id: userId,
      label: 'Repo session',
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'test',
      session_path: worktree,
    });
    globalSessionId = await insertTestSession(db, {
      user_id: userId,
      label: 'Global session',
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'test',
      session_path: 'repos',
    });
  });

  function makeCtx({ isGlobal = false } = {}) {
    const id = isGlobal ? globalSessionId : sessionId;
    return {
      app,
      db,
      callerAgent: { id: 7 },
      absoluteSessionPath: isGlobal ? '' : worktree,
      getSession: async () => db('sessions').where({ id }).first(),
    };
  }

  it('saves a worktree file for download and lists/reads/deletes it', async () => {
    fs.writeFileSync(path.join(worktree, 'output.csv'), 'a,b\n1,2\n');
    const ctx = makeCtx();

    const saveTool = createSaveSessionFileTool(ctx);
    const saved = payload(
      await saveTool.handler({
        file_path: 'output.csv',
        description: 'Generated CSV',
      })
    );
    expect(saved).toMatchObject({ ok: true });
    expect(saved.file.filename).toBe('output.csv');
    expect(saved.file.source).toBe('agent');
    expect(saved.file.description).toBe('Generated CSV');
    expect(saved.file.download_url).toBe(`/api/session-files/${saved.file.id}/download`);

    const listTool = createListSessionFilesTool(ctx);
    const listed = payload(await listTool.handler({ source: 'agent' }));
    expect(listed.ok).toBe(true);
    expect(listed.files).toHaveLength(1);
    expect(listed.files[0].id).toBe(saved.file.id);

    const readTool = createReadSessionFileTool(ctx);
    const readRes = payload(await readTool.handler({ file_id: saved.file.id }));
    expect(readRes.ok).toBe(true);
    expect(readRes.content).toBe('a,b\n1,2\n');
    expect(readRes.has_more).toBe(false);

    const copyRes = payload(
      await readTool.handler({ filename: 'output.csv', copy_to: 'sub/copied.csv' })
    );
    expect(copyRes.ok).toBe(true);
    expect(fs.readFileSync(path.join(worktree, 'sub/copied.csv'), 'utf8')).toBe('a,b\n1,2\n');

    const delTool = createDeleteSessionFileTool(ctx);
    const delRes = payload(await delTool.handler({ file_id: saved.file.id }));
    expect(delRes.ok).toBe(true);
    expect((await listTool.handler({})).content[0].text).toContain('"files": []');
  });

  it('supports content/base64 uploads in global sessions and blocks path traversal', async () => {
    const globalCtx = makeCtx({ isGlobal: true });
    const saveTool = createSaveSessionFileTool(globalCtx);
    const saved = payload(
      await saveTool.handler({
        filename: 'summary.md',
        content: '# Hello\nWorld\n',
      })
    );
    expect(saved).toMatchObject({ ok: true });
    expect(saved.file.mime_type).toBe('text/markdown; charset=utf-8');
    const globalRow = await db('session_files').where({ id: saved.file.id }).first();
    expect(
      fs.existsSync(
        path.join(
          filesDirCfg.dataDir,
          'global-sessions',
          String(globalSessionId),
          'files',
          globalRow.file_slug
        )
      )
    ).toBe(true);

    const repoCtx = makeCtx({ isGlobal: false });
    const repoSave = createSaveSessionFileTool(repoCtx);
    const traversal = payload(await repoSave.handler({ file_path: '../secret.txt' }));
    expect(traversal.ok).toBe(false);

    const repoRead = createReadSessionFileTool(repoCtx);
    await app.service('session-files').create(
      {
        session_id: sessionId,
        filename: 'input.txt',
        bytes: Buffer.from('user-bytes'),
        source: 'user',
      },
      { provider: undefined, user: { id: userId } }
    );
    const copyTraversal = payload(
      await repoRead.handler({ filename: 'input.txt', copy_to: '../../outside.txt' })
    );
    expect(copyTraversal.ok).toBe(false);
  });

  it('never roots global session file_path or copy_to at shared DATA_DIR/repos', async () => {
    const sharedRepoFile = path.join(filesDirCfg.reposDir, 'acme-app', 'main', 'README.md');
    fs.mkdirSync(path.dirname(sharedRepoFile), { recursive: true });
    fs.writeFileSync(sharedRepoFile, 'shared-repo-secret');

    const globalCtx = makeCtx({ isGlobal: true });
    const saveTool = createSaveSessionFileTool(globalCtx);
    const readTool = createReadSessionFileTool(globalCtx);

    const readFromSharedRepos = payload(
      await saveTool.handler({ file_path: 'acme-app/main/README.md' })
    );
    expect(readFromSharedRepos.ok).toBe(false);

    await app.service('session-files').create(
      {
        session_id: globalSessionId,
        filename: 'payload.txt',
        bytes: Buffer.from('overwrite-attempt'),
        source: 'user',
      },
      { provider: undefined, user: { id: userId } }
    );
    const copyToSharedRepos = payload(
      await readTool.handler({ filename: 'payload.txt', copy_to: 'acme-app/main/README.md' })
    );
    expect(copyToSharedRepos.ok).toBe(true);
    // Must land in the private global workspace, NOT in shared REPOS_DIR.
    expect(fs.readFileSync(sharedRepoFile, 'utf8')).toBe('shared-repo-secret');
    expect(copyToSharedRepos.copied_to).toBe('acme-app/main/README.md');
  });

  it('stores repo session files in sessions/<id>/files next to the worktree', async () => {
    const relWorktree = path.join('repos', 'acme', 'sessions', 'abc', 'worktree');
    const absWorktree = path.join(filesDirCfg.dataDir, relWorktree);
    fs.mkdirSync(absWorktree, { recursive: true });
    const id = await insertTestSession(db, {
      user_id: userId,
      label: 'Home',
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'test',
      session_path: relWorktree,
    });
    const ctx = {
      app,
      db,
      callerAgent: { id: 7 },
      getSession: async () => db('sessions').where({ id }).first(),
    };
    const saveTool = createSaveSessionFileTool(ctx);
    const saved = payload(await saveTool.handler({ filename: 'out.txt', content: 'hi' }));
    expect(saved.ok).toBe(true);
    const row = await db('session_files').where({ id: saved.file.id }).first();
    expect(
      fs.existsSync(
        path.join(filesDirCfg.dataDir, 'repos', 'acme', 'sessions', 'abc', 'files', row.file_slug)
      )
    ).toBe(true);
  });
});
