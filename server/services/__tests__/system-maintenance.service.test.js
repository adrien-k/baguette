import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { requirePublicService } from '../feathers/public-services.js';
import { registerSystemMaintenanceService } from '../feathers/system-maintenance.service.js';
import { invalidateStorageCache } from '../storage-hygiene.js';
import { dockerDiskUsage, dockerSystemPrune } from '../docker-storage.js';

vi.mock('../docker-storage.js', () => ({
  dockerDiskUsage: vi.fn(),
  dockerSystemPrune: vi.fn(),
}));

const db = createTestDb();

const adminParams = { provider: 'rest', user: { id: 1, admin: 1 } };
const userParams = { provider: 'rest', user: { id: 2, admin: 0 } };

const DOCKER_USAGE = {
  available: true,
  images: { size_bytes: 100, reclaimable_bytes: 10, total_count: 2, active_count: 1 },
  containers: { size_bytes: 50, reclaimable_bytes: 5, total_count: 3, active_count: 1 },
};

let app;
let dataDir;
let homeDir;
let repoName;

async function write(filePath, contents) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function repoRoot() {
  return path.join(dataDir, 'repos', repoName);
}

beforeEach(async () => {
  invalidateStorageCache();
  vi.mocked(dockerDiskUsage).mockReset();
  vi.mocked(dockerSystemPrune).mockReset();
  vi.mocked(dockerDiskUsage).mockResolvedValue(DOCKER_USAGE);
  vi.mocked(dockerSystemPrune).mockResolvedValue({
    reclaimed_bytes: 15,
    stdout: 'Total reclaimed space: 15B',
    stderr: '',
  });
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'baguette-sysmaint-'));
  homeDir = await mkdtemp(path.join(os.tmpdir(), 'baguette-syshome-'));
  repoName = `feat007-${Math.random().toString(36).slice(2)}`;

  await db('users').insert([
    { id: 1, github_id: 1, username: 'admin', status: 'approved', admin: 1 },
    { id: 2, github_id: 2, username: 'member', status: 'approved', admin: 0 },
  ]);

  app = feathers();
  app.set('db', db);
  registerSystemMaintenanceService(app, 'system-maintenance', { dataDir, homeDir });
  await app.setup();
});

afterEach(async () => {
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
  if (homeDir) {
    await rm(homeDir, { recursive: true, force: true });
  }
});

const service = () => app.service('system-maintenance');

describe('system-maintenance access', () => {
  it('is a public service and rejects non-admins with 403 on every method', async () => {
    expect(() =>
      requirePublicService({ path: 'system-maintenance', params: { provider: 'rest' } })
    ).not.toThrow();

    const calls = [
      () => service().storageBreakdown({}, userParams),
      () => service().pruneOrphanWorktrees({}, userParams),
      () => service().dockerStorage({}, userParams),
      () => service().pruneDockerSystem({}, userParams),
      () => service().homeCaches({}, userParams),
      () => service().wipeHomeCache({ id: 'npm' }, userParams),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({ code: 403 });
    }
  });
});

describe('storage breakdown and orphan prune', () => {
  it('keeps active sessions and subagent worktrees and prunes true orphans', async () => {
    const activeWorktree = path.join(repoRoot(), 'sessions', 'active', 'worktree');
    const subagent = path.join(repoRoot(), 'sessions', 'isolated', 'sub-worktrees', '2446');
    const orphan = path.join(repoRoot(), 'sessions', 'orphan');
    const archivedDir = path.join(repoRoot(), 'sessions', 'archived');
    await write(path.join(activeWorktree, 'keep.txt'), 'active');
    await write(path.join(subagent, 'keep.txt'), 'subagent');
    await write(path.join(orphan, 'gone.txt'), 'orphan');
    await write(path.join(archivedDir, 'gone.txt'), 'archived');

    const activeId = await insertTestSession(db, {
      user_id: 1,
      repo_full_name: `acme/${repoName}`,
      base_branch: 'main',
      initial_prompt: 'go',
      session_path: path.join('repos', repoName, 'sessions', 'active', 'worktree'),
    });
    await db('agents').insert({
      session_id: activeId,
      name: 'Subagent',
      agent_type: 'subagent',
      is_primary: 0,
      status: 'stopped',
      current_turn_id: 0,
      worktree_path: path.join('repos', repoName, 'sessions', 'isolated', 'sub-worktrees', '2446'),
    });
    await insertTestSession(db, {
      user_id: 1,
      repo_full_name: `acme/${repoName}`,
      base_branch: 'main',
      initial_prompt: 'old',
      session_path: path.join('repos', repoName, 'sessions', 'archived', 'worktree'),
      archived_at: new Date().toISOString(),
      pr_status: 'merged',
    });

    const breakdown = await service().storageBreakdown({ force_refresh: true }, adminParams);
    const repo = breakdown.repos.find((row) => row.name === repoName);
    expect(repo).toMatchObject({ session_count: 4, orphan_count: 2 });
    expect(breakdown.orphans.map((row) => row.session_dir).sort()).toEqual(['archived', 'orphan']);
    expect(breakdown.retention).toBeUndefined();
    expect(breakdown.cached).toBe(false);
    expect(typeof breakdown.total_bytes).toBe('number');

    const pruned = await service().pruneOrphanWorktrees({}, adminParams);
    expect(pruned.deleted_count).toBe(2);
    expect(pruned.deleted_paths.sort()).toEqual([archivedDir, orphan].sort());
    expect(await exists(path.join(activeWorktree, 'keep.txt'))).toBe(true);
    expect(await exists(path.join(subagent, 'keep.txt'))).toBe(true);
    expect(await exists(orphan)).toBe(false);

    const liveGlobalId = await insertTestSession(db, {
      user_id: 1,
      is_global: 1,
      repo_full_name: '',
      base_branch: '',
      initial_prompt: 'global',
      session_path: 'repos',
    });
    const liveGlobal = path.join(dataDir, 'global-sessions', String(liveGlobalId));
    const orphanGlobal = path.join(dataDir, 'global-sessions', '9999');
    await write(path.join(liveGlobal, 'files', 'keep.txt'), 'keep');
    await write(path.join(orphanGlobal, 'files', 'gone.txt'), 'gone');
    const globalBreakdown = await service().storageBreakdown({ force_refresh: true }, adminParams);
    expect(globalBreakdown.orphans.some((row) => row.path === orphanGlobal)).toBe(true);
    expect(globalBreakdown.orphans.some((row) => row.path === liveGlobal)).toBe(false);
    await service().pruneOrphanWorktrees({}, adminParams);
    expect(await exists(liveGlobal)).toBe(true);
    expect(await exists(orphanGlobal)).toBe(false);
    expect(await exists(archivedDir)).toBe(false);

    await rm(repoRoot(), { recursive: true, force: true });
  });
});

describe('docker storage', () => {
  it('returns docker df usage and runs system prune', async () => {
    await expect(service().dockerStorage({}, adminParams)).resolves.toEqual(DOCKER_USAGE);
    await expect(service().pruneDockerSystem({}, adminParams)).resolves.toEqual({
      reclaimed_bytes: 15,
      stdout: 'Total reclaimed space: 15B',
      stderr: '',
    });
    expect(dockerDiskUsage).toHaveBeenCalledTimes(1);
    expect(dockerDiskUsage).toHaveBeenCalledWith(undefined, { forceRefresh: false });
    expect(dockerSystemPrune).toHaveBeenCalledTimes(1);
  });

  it('passes force_refresh through to docker df', async () => {
    await service().dockerStorage({ force_refresh: true }, adminParams);
    expect(dockerDiskUsage).toHaveBeenCalledWith(undefined, { forceRefresh: true });
  });
});

describe('home caches', () => {
  it('lists and wipes caches under the injected home directory', async () => {
    await write(path.join(homeDir, '.npm', 'index.json'), 'pkgs');
    const listed = await service().homeCaches({}, adminParams);
    expect(listed.home).toBe(path.resolve(homeDir));
    expect(listed.caches.map((row) => row.id)).toEqual(['npm']);

    await expect(service().wipeHomeCache({}, adminParams)).rejects.toMatchObject({ code: 400 });
    await expect(service().wipeHomeCache({ id: 'nope' }, adminParams)).rejects.toMatchObject({
      code: 400,
    });

    const wiped = await service().wipeHomeCache({ id: 'npm' }, adminParams);
    expect(wiped.deleted_count).toBe(1);
    expect(await exists(path.join(homeDir, '.npm'))).toBe(false);
  });
});
