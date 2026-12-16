import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { migrateSessionSidecarDirs } from '../lib/migrate-session-sidecars.js';

const db = createTestDb();

let dataDir;

async function write(filePath, contents) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents);
}

async function exists(filePath) {
  try {
    await readFile(filePath);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  dataDir = path.join(
    os.tmpdir(),
    `baguette-sidecar-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dataDir, { recursive: true });
  await db('users').insert({
    id: 1,
    github_id: 1,
    username: 'u',
    status: 'approved',
    created_at: new Date().toISOString(),
  });
});

afterEach(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

describe('migrateSessionSidecarDirs', () => {
  it('moves live session files and nested event logs into the session home', async () => {
    const globalId = await insertTestSession(db, {
      user_id: 1,
      is_global: 1,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'g',
      session_path: 'repos',
    });
    const repoId = await insertTestSession(db, {
      user_id: 1,
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'r',
      session_path: 'repos/acme/sessions/abc/worktree',
    });

    const globalUpload = path.join(dataDir, 'session-files', String(globalId), 'slug-g');
    const repoUpload = path.join(dataDir, 'session-files', String(repoId), 'slug-r');
    const nestedLog = path.join(
      dataDir,
      'agent-events',
      String(globalId),
      'agent-events',
      'chat-1.jsonl'
    );
    const flatLog = path.join(dataDir, 'agent-events', String(repoId), 'review-2.jsonl');
    const unknown = path.join(dataDir, 'session-files', '99999', 'orphan');
    await write(globalUpload, 'g-file');
    await write(repoUpload, 'r-file');
    await write(nestedLog, 'g-log');
    await write(flatLog, 'r-log');
    await write(unknown, 'leave-me');

    const result = await migrateSessionSidecarDirs(db, dataDir);
    expect(result).toEqual({ moved_files: 2, moved_events: 2 });

    expect(
      await readFile(
        path.join(dataDir, 'global-sessions', String(globalId), 'files', 'slug-g'),
        'utf8'
      )
    ).toBe('g-file');
    expect(
      await readFile(
        path.join(dataDir, 'repos', 'acme', 'sessions', 'abc', 'files', 'slug-r'),
        'utf8'
      )
    ).toBe('r-file');
    expect(
      await readFile(
        path.join(dataDir, 'global-sessions', String(globalId), 'agent-events', 'chat-1.jsonl'),
        'utf8'
      )
    ).toBe('g-log');
    expect(
      await readFile(
        path.join(dataDir, 'repos', 'acme', 'sessions', 'abc', 'agent-events', 'review-2.jsonl'),
        'utf8'
      )
    ).toBe('r-log');

    expect(await exists(globalUpload)).toBe(false);
    expect(await exists(nestedLog)).toBe(false);
    expect(await exists(unknown)).toBe(true);
  });

  it('does not touch host sidecars for ids missing from this database', async () => {
    const leftover = path.join(dataDir, 'session-files', '1', 'x');
    await write(leftover, 'keep');
    const result = await migrateSessionSidecarDirs(db, dataDir);
    expect(result).toEqual({ moved_files: 0, moved_events: 0 });
    expect(await exists(leftover)).toBe(true);
  });
});
