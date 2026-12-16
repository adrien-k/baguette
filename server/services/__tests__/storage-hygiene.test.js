import { mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORAGE_CACHE_TTL_MS,
  findOrphanSessionDirs,
  invalidateStorageCache,
  pruneOldEventLogs,
  pruneOrphanWorktreeDirs,
  scanStorage,
} from '../storage-hygiene.js';

const MS_PER_DAY = 86_400_000;

let dataDir;

async function write(filePath, contents) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents);
}

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  invalidateStorageCache();
  dataDir = path.join(
    os.tmpdir(),
    `baguette-hygiene-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dataDir, { recursive: true });
});

afterEach(async () => {
  invalidateStorageCache();
  vi.restoreAllMocks();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

describe('scanStorage', () => {
  it('sums repos, images, session files, agent events, and sqlite files', async () => {
    await write(path.join(dataDir, 'baguette.sqlite3'), 'db');
    await write(path.join(dataDir, 'baguette.sqlite3-wal'), 'wal');
    await write(path.join(dataDir, 'images', 'a.png'), 'img');
    await write(path.join(dataDir, 'session-files', 'b.txt'), 'sf');
    await write(path.join(dataDir, 'agent-events', '1', 'agent-events', 'chat-1.jsonl'), 'ev');
    await write(path.join(dataDir, 'repos', 'acme', 'HEAD'), 'ref');
    await write(path.join(dataDir, 'repos', 'acme', 'sessions', 's1', 'file.txt'), 'repo');

    const scan = await scanStorage(dataDir);
    expect(scan.cached).toBe(false);
    expect(scan.database_bytes).toBe(5);
    expect(scan.images_bytes).toBe(3);
    expect(scan.session_files_bytes).toBe(2);
    expect(scan.agent_events_bytes).toBe(2);
    expect(scan.repos_bytes).toBe(7);
    expect(scan.total_bytes).toBe(5 + 3 + 2 + 2 + 7);
    expect(scan.repos).toEqual([
      expect.objectContaining({
        name: 'acme',
        total_bytes: 7,
        sessions: [
          expect.objectContaining({
            session_dir: 's1',
          }),
        ],
      }),
    ]);
  });

  it('caches for 60s unless forceRefresh or invalidateStorageCache is used', async () => {
    await write(path.join(dataDir, 'images', 'a.txt'), 'a');
    const realNow = Date.now();
    let now = realNow;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const first = await scanStorage(dataDir);
    await write(path.join(dataDir, 'images', 'b.txt'), 'bbbb');
    const cached = await scanStorage(dataDir);
    expect(cached.cached).toBe(true);
    expect(cached.computed_at).toBe(first.computed_at);
    expect(cached.images_bytes).toBe(first.images_bytes);

    const refreshed = await scanStorage(dataDir, { forceRefresh: true });
    expect(refreshed.cached).toBe(false);
    expect(refreshed.images_bytes).toBe(5);

    now += STORAGE_CACHE_TTL_MS + 1;
    const expired = await scanStorage(dataDir);
    expect(expired.cached).toBe(false);

    invalidateStorageCache();
    const cleared = await scanStorage(dataDir);
    expect(cleared.cached).toBe(false);
  });
});

describe('findOrphanSessionDirs', () => {
  it('never flags active sessions or directories that contain a subagent worktree', async () => {
    const activeWorktree = path.join(dataDir, 'repos', 'acme', 'sessions', 'active', 'worktree');
    const subagent = path.join(
      dataDir,
      'repos',
      'acme',
      'sessions',
      'isolated',
      'sub-worktrees',
      '2446'
    );
    const orphan = path.join(dataDir, 'repos', 'acme', 'sessions', 'orphan');
    await write(path.join(activeWorktree, 'keep.txt'), 'active');
    await write(path.join(subagent, 'keep.txt'), 'sub');
    await write(path.join(orphan, 'gone.txt'), 'orphan');

    const { orphans } = await findOrphanSessionDirs({
      dataDir,
      activeSessionDirs: [activeWorktree],
      activeWorktreePaths: [subagent],
    });

    expect(orphans.map((row) => row.session_dir)).toEqual(['orphan']);
    expect(orphans[0]).toMatchObject({
      repo_name: 'acme',
      path: orphan,
      size_bytes: 6,
    });
    expect(orphans[0].mtime_iso).toEqual(expect.any(String));
  });
});

describe('pruneOrphanWorktreeDirs', () => {
  it('deletes only validated session directories and rejects traversal', async () => {
    const orphan = path.join(dataDir, 'repos', 'acme', 'sessions', 'orphan');
    const active = path.join(dataDir, 'repos', 'acme', 'sessions', 'active');
    const repoRoot = path.join(dataDir, 'repos', 'acme');
    await write(path.join(orphan, 'gone.txt'), 'orphan-bytes');
    await write(path.join(active, 'keep.txt'), 'keep');

    await expect(
      pruneOrphanWorktreeDirs({
        dataDir,
        orphanPaths: [`${orphan}/../../..`, orphan],
      })
    ).rejects.toThrow(/traversal/);
    expect(await exists(orphan)).toBe(true);
    expect(await exists(active)).toBe(true);

    await expect(
      pruneOrphanWorktreeDirs({
        dataDir,
        orphanPaths: [dataDir, repoRoot, path.join(dataDir, 'repos', 'acme', 'main')],
      })
    ).rejects.toThrow(/Refusing to delete/);
    expect(await exists(repoRoot)).toBe(true);

    const result = await pruneOrphanWorktreeDirs({ dataDir, orphanPaths: [orphan] });
    expect(result.deleted_count).toBe(1);
    expect(result.freed_bytes).toBe(Buffer.byteLength('orphan-bytes'));
    expect(result.deleted_paths).toEqual([orphan]);
    expect(await exists(orphan)).toBe(false);
    expect(await exists(active)).toBe(true);

    const cached = await scanStorage(dataDir);
    expect(cached.cached).toBe(false);
  });
});

describe('pruneOldEventLogs', () => {
  it('deletes only aged chat/review jsonl files under agent-events directories', async () => {
    const globalDir = path.join(dataDir, 'agent-events', '9', 'agent-events');
    const sessionDir = path.join(dataDir, 'repos', 'acme', 'sessions', 'active');
    const sessionLogs = path.join(sessionDir, 'agent-events');
    const old = new Date(Date.now() - 10 * MS_PER_DAY);
    const recent = new Date();

    const oldGlobal = path.join(globalDir, 'chat-old.jsonl');
    const recentGlobal = path.join(globalDir, 'review-new.jsonl');
    const notes = path.join(globalDir, 'notes.txt');
    const oldSession = path.join(sessionLogs, 'review-turn_1.jsonl');
    const stray = path.join(sessionDir, 'chat-not-here.jsonl');
    await write(oldGlobal, 'old-global');
    await write(recentGlobal, 'new');
    await write(notes, 'keep-notes');
    await write(oldSession, 'old-session');
    await write(stray, 'stray');
    await utimes(oldGlobal, old, old);
    await utimes(oldSession, old, old);
    await utimes(notes, old, old);
    await utimes(recentGlobal, recent, recent);

    const outside = path.join(os.tmpdir(), `outside-events-${Date.now()}`, 'agent-events');
    await write(path.join(outside, 'chat-old.jsonl'), 'nope');
    await utimes(path.join(outside, 'chat-old.jsonl'), old, old);

    const result = await pruneOldEventLogs({
      dataDir,
      sessionDirs: [sessionDir, path.dirname(outside)],
      olderThanDays: 7,
    });

    expect(result).toEqual({
      deleted_count: 2,
      freed_bytes: Buffer.byteLength('old-global') + Buffer.byteLength('old-session'),
    });
    expect(await exists(oldGlobal)).toBe(false);
    expect(await exists(oldSession)).toBe(false);
    expect(await exists(recentGlobal)).toBe(true);
    expect(await exists(notes)).toBe(true);
    expect(await exists(stray)).toBe(true);
    expect(await exists(path.join(outside, 'chat-old.jsonl'))).toBe(true);
    await rm(path.dirname(outside), { recursive: true, force: true });
  });
});
