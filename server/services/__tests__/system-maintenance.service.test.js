import { access, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { requirePublicService } from '../feathers/public-services.js';
import { registerSystemMaintenanceService } from '../feathers/system-maintenance.service.js';
import { invalidateStorageCache } from '../storage-hygiene.js';

const db = createTestDb();
const MS_PER_DAY = 86_400_000;

const adminParams = { provider: 'rest', user: { id: 1, admin: 1 } };
const userParams = { provider: 'rest', user: { id: 2, admin: 0 } };

let app;
let dataDir;
let repoName;
let archivedIds;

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
  archivedIds = [];
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'baguette-sysmaint-'));
  repoName = `feat007-${Math.random().toString(36).slice(2)}`;

  await db('users').insert([
    { id: 1, github_id: 1, username: 'admin', status: 'approved', admin: 1 },
    { id: 2, github_id: 2, username: 'member', status: 'approved', admin: 0 },
  ]);

  app = feathers();
  app.set('db', db);
  app.use(
    'sessions',
    {
      async archive(id) {
        archivedIds.push(id);
        await db('sessions').where({ id }).update({
          archived_at: new Date().toISOString(),
          status: 'archived',
        });
        return { id };
      },
    },
    { methods: ['archive'] }
  );
  registerSystemMaintenanceService(app, 'system-maintenance', { dataDir });
  await app.setup();
});

afterEach(async () => {
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

const service = () => app.service('system-maintenance');

describe('system-maintenance access', () => {
  it('is a public service and rejects non-admins with 403 on every method', async () => {
    expect(() =>
      requirePublicService({ path: 'system-maintenance', params: { provider: 'rest' } })
    ).not.toThrow();

    const calls = [
      () => service().retentionSettings({}, userParams),
      () => service().storageBreakdown({}, userParams),
      () => service().pruneOrphanWorktrees({}, userParams),
      () => service().pruneEventLogs({ older_than_days: 7 }, userParams),
      () =>
        service().updateRetentionSettings(
          { auto_archive_merged_days: 1, event_log_retention_days: 1 },
          userParams
        ),
      () => service().runHousekeeping({}, userParams),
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
    expect(await service().retentionSettings({}, adminParams)).toEqual({
      auto_archive_merged_days: null,
      event_log_retention_days: null,
    });
    expect(breakdown.retention).toEqual({
      auto_archive_merged_days: null,
      event_log_retention_days: null,
    });
    expect(breakdown.cached).toBe(false);
    expect(typeof breakdown.total_bytes).toBe('number');

    const pruned = await service().pruneOrphanWorktrees({}, adminParams);
    expect(pruned.deleted_count).toBe(2);
    expect(pruned.deleted_paths.sort()).toEqual([archivedDir, orphan].sort());
    expect(await exists(path.join(activeWorktree, 'keep.txt'))).toBe(true);
    expect(await exists(path.join(subagent, 'keep.txt'))).toBe(true);
    expect(await exists(orphan)).toBe(false);
    expect(await exists(archivedDir)).toBe(false);

    await rm(repoRoot(), { recursive: true, force: true });
  });
});

describe('event log prune and retention', () => {
  it('rejects invalid thresholds and deletes only aged matching logs', async () => {
    await expect(
      service().pruneEventLogs({ older_than_days: 0 }, adminParams)
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      service().pruneEventLogs({ older_than_days: 1.5 }, adminParams)
    ).rejects.toMatchObject({ code: 400 });

    const sessionDir = path.join(repoRoot(), 'sessions', 'active');
    await insertTestSession(db, {
      user_id: 1,
      repo_full_name: `acme/${repoName}`,
      base_branch: 'main',
      initial_prompt: 'go',
      session_path: path.join('repos', repoName, 'sessions', 'active', 'worktree'),
    });

    const old = new Date(Date.now() - 10 * MS_PER_DAY);
    const oldLog = path.join(sessionDir, 'agent-events', 'chat-old.jsonl');
    const keepLog = path.join(sessionDir, 'agent-events', 'review-new.jsonl');
    const notes = path.join(sessionDir, 'agent-events', 'notes.txt');
    await write(oldLog, 'old');
    await write(keepLog, 'new');
    await write(notes, 'notes');
    await utimes(oldLog, old, old);
    await utimes(notes, old, old);

    const result = await service().pruneEventLogs({ older_than_days: 7 }, adminParams);
    expect(result.deleted_count).toBe(1);
    expect(result.freed_bytes).toBe(3);
    expect(await exists(oldLog)).toBe(false);
    expect(await exists(keepLog)).toBe(true);
    expect(await exists(notes)).toBe(true);
    await rm(repoRoot(), { recursive: true, force: true });
  });

  it('persists retention settings and clears them with null', async () => {
    await expect(
      service().updateRetentionSettings({ auto_archive_merged_days: 0 }, adminParams)
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      service().updateRetentionSettings({ event_log_retention_days: 2.2 }, adminParams)
    ).rejects.toMatchObject({ code: 400 });

    const saved = await service().updateRetentionSettings(
      { auto_archive_merged_days: 12, event_log_retention_days: 30 },
      adminParams
    );
    expect(saved).toEqual({
      auto_archive_merged_days: 12,
      event_log_retention_days: 30,
    });
    let row = await db('instance_settings').where({ id: 1 }).first();
    expect(row.auto_archive_merged_days).toBe(12);
    expect(row.event_log_retention_days).toBe(30);

    const cleared = await service().updateRetentionSettings(
      { auto_archive_merged_days: null, event_log_retention_days: undefined },
      adminParams
    );
    expect(cleared).toEqual({
      auto_archive_merged_days: null,
      event_log_retention_days: null,
    });
    row = await db('instance_settings').where({ id: 1 }).first();
    expect(row.auto_archive_merged_days).toBeNull();
    expect(row.event_log_retention_days).toBeNull();
  });

  it('inserts the singleton row when it is missing', async () => {
    await db('instance_settings').del();
    const saved = await service().updateRetentionSettings(
      { auto_archive_merged_days: 4, event_log_retention_days: 2 },
      adminParams
    );
    expect(saved).toEqual({ auto_archive_merged_days: 4, event_log_retention_days: 2 });
    const row = await db('instance_settings').where({ id: 1 }).first();
    expect(row.event_log_retention_days).toBe(2);
  });
});

describe('runHousekeeping', () => {
  it('prunes event logs and archives old merged sessions from retention settings', async () => {
    await service().updateRetentionSettings(
      { auto_archive_merged_days: 5, event_log_retention_days: 3 },
      adminParams
    );

    const oldStamp = new Date(Date.now() - 10 * MS_PER_DAY).toISOString();
    const recentStamp = new Date().toISOString();
    const oldMerged = await insertTestSession(db, {
      user_id: 1,
      repo_full_name: 'acme/old',
      base_branch: 'main',
      initial_prompt: 'old',
      pr_status: 'merged',
      updated_at: oldStamp,
    });
    const recentMerged = await insertTestSession(db, {
      user_id: 1,
      repo_full_name: 'acme/new',
      base_branch: 'main',
      initial_prompt: 'new',
      pr_status: 'merged',
      updated_at: recentStamp,
    });
    const oldOpen = await insertTestSession(db, {
      user_id: 1,
      repo_full_name: 'acme/open',
      base_branch: 'main',
      initial_prompt: 'open',
      pr_status: 'open',
      updated_at: oldStamp,
    });
    await db('sessions').where({ id: oldMerged }).update({ updated_at: oldStamp });
    await db('sessions').where({ id: recentMerged }).update({ updated_at: recentStamp });
    await db('sessions').where({ id: oldOpen }).update({ updated_at: oldStamp });

    const logDir = path.join(dataDir, 'agent-events', `hk-${repoName}`, 'agent-events');
    const oldLog = path.join(logDir, 'chat-old.jsonl');
    await write(oldLog, 'bye');
    await utimes(
      oldLog,
      new Date(Date.now() - 10 * MS_PER_DAY),
      new Date(Date.now() - 10 * MS_PER_DAY)
    );

    const result = await service().runHousekeeping();
    expect(result.archived_count).toBe(1);
    expect(archivedIds).toEqual([oldMerged]);
    expect(result.event_logs.deleted_count).toBe(1);
    expect(await exists(oldLog)).toBe(false);

    const rows = await db('sessions').select('id', 'archived_at');
    const byId = new Map(rows.map((row) => [row.id, row.archived_at]));
    expect(byId.get(oldMerged)).toBeTruthy();
    expect(byId.get(recentMerged)).toBeFalsy();
    expect(byId.get(oldOpen)).toBeFalsy();
  });
});
