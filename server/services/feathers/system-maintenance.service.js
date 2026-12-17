import os from 'node:os';
import path from 'node:path';
import { BadRequest, NotFound } from 'feathers/errors';
import { DATA_DIR, resolveDataDirRelativePath } from '../../config.js';
import { requireAdmin, requireUser } from './hooks.js';
import { findOrphanSessionDirs, pruneOrphanWorktreeDirs } from '../storage-hygiene.js';
import { dockerDiskUsage, dockerSystemPrune } from '../docker-storage.js';
import { scanHomeCaches, wipeAllHomeCaches, wipeHomeCache } from '../home-caches.js';
import { isSharedGlobalCwd, sessionHomeDir } from '../session-home.js';
import { isGlobalSession } from '../../../shared/session-scope.js';

function resolveStoredPath(storedPath, dataDir) {
  if (storedPath == null || storedPath === '') return null;
  if (dataDir === DATA_DIR) {
    return resolveDataDirRelativePath(storedPath);
  }
  return path.isAbsolute(storedPath) ? storedPath : path.join(dataDir, storedPath);
}

function sessionDirFromStoredPath(storedPath, dataDir) {
  const absolute = resolveStoredPath(storedPath, dataDir);
  if (!absolute) return null;
  const resolved = path.resolve(absolute);
  if (path.basename(resolved) === 'worktree') return path.dirname(resolved);
  return resolved;
}

class SystemMaintenanceService {
  constructor(options) {
    this.options = options;
  }

  setup(app) {
    this.app = app;
  }

  get db() {
    return this.options.Model;
  }

  get dataDir() {
    return this.options.dataDir ? path.resolve(this.options.dataDir) : DATA_DIR;
  }

  get homeDir() {
    return this.options.homeDir ? path.resolve(this.options.homeDir) : os.homedir();
  }

  async get() {
    throw new NotFound();
  }

  async _activeProtectionPaths() {
    const sessions = await this.db('sessions')
      .select('id', 'session_path', 'is_global')
      .whereNull('archived_at');
    const agents = await this.db('agents')
      .join('sessions', 'sessions.id', 'agents.session_id')
      .whereNull('sessions.archived_at')
      .whereNotNull('agents.worktree_path')
      .select('agents.worktree_path');

    const activeSessionDirs = [];
    for (const row of sessions) {
      const home = sessionHomeDir(row, this.dataDir);
      if (home) activeSessionDirs.push(home);
      if (isGlobalSession(row) || isSharedGlobalCwd(row.session_path)) continue;
      const dir = sessionDirFromStoredPath(row.session_path, this.dataDir);
      if (dir) activeSessionDirs.push(dir);
    }
    const activeWorktreePaths = [];
    for (const row of agents) {
      if (row.worktree_path == null || row.worktree_path === '') continue;
      // Keep the worktree path exact so a nested subagent checkout still
      // protects its parent session directory.
      const absolute = resolveStoredPath(row.worktree_path, this.dataDir);
      if (!absolute) continue;
      activeWorktreePaths.push(path.resolve(absolute));
    }
    return { activeSessionDirs, activeWorktreePaths };
  }

  async storageBreakdown(data) {
    const forceRefresh = Boolean(data?.force_refresh);
    const { activeSessionDirs, activeWorktreePaths } = await this._activeProtectionPaths();
    const { scan, orphans } = await findOrphanSessionDirs({
      dataDir: this.dataDir,
      activeSessionDirs,
      activeWorktreePaths,
      forceRefresh,
    });
    const orphanCountByRepo = new Map();
    for (const orphan of orphans) {
      orphanCountByRepo.set(orphan.repo_name, (orphanCountByRepo.get(orphan.repo_name) ?? 0) + 1);
    }
    return {
      cached: scan.cached,
      computed_at: scan.computed_at,
      total_bytes: scan.total_bytes,
      database_bytes: scan.database_bytes,
      images_bytes: scan.images_bytes,
      session_files_bytes: scan.session_files_bytes,
      agent_events_bytes: scan.agent_events_bytes,
      global_sessions_bytes: scan.global_sessions_bytes,
      repos_bytes: scan.repos_bytes,
      repos: scan.repos.map((repo) => ({
        name: repo.name,
        total_bytes: repo.total_bytes,
        session_count: repo.sessions.length,
        orphan_count: orphanCountByRepo.get(repo.name) ?? 0,
      })),
      orphans,
    };
  }

  async pruneOrphanWorktrees() {
    const { activeSessionDirs, activeWorktreePaths } = await this._activeProtectionPaths();
    const { orphans } = await findOrphanSessionDirs({
      dataDir: this.dataDir,
      activeSessionDirs,
      activeWorktreePaths,
      forceRefresh: true,
    });
    return pruneOrphanWorktreeDirs({
      dataDir: this.dataDir,
      orphanPaths: orphans.map((orphan) => orphan.path),
    });
  }

  async dockerStorage(data) {
    return dockerDiskUsage(undefined, { forceRefresh: Boolean(data?.force_refresh) });
  }

  async pruneDockerSystem() {
    return dockerSystemPrune();
  }

  async homeCaches() {
    return scanHomeCaches({ home: this.homeDir, dataDir: this.dataDir });
  }

  async wipeHomeCache(data) {
    const id = data?.id;
    if (id === 'all') {
      return wipeAllHomeCaches({ home: this.homeDir, dataDir: this.dataDir });
    }
    if (typeof id !== 'string' || !id.trim()) {
      throw new BadRequest('id is required');
    }
    try {
      return await wipeHomeCache({
        id: id.trim(),
        home: this.homeDir,
        dataDir: this.dataDir,
      });
    } catch (err) {
      if (String(err?.message ?? '').startsWith('Unknown home cache')) {
        throw new BadRequest(err.message);
      }
      throw err;
    }
  }
}

export function registerSystemMaintenanceService(
  app,
  servicePath = 'system-maintenance',
  { dataDir, homeDir } = {}
) {
  app.use(servicePath, new SystemMaintenanceService({ Model: app.get('db'), dataDir, homeDir }), {
    methods: [
      'storageBreakdown',
      'pruneOrphanWorktrees',
      'dockerStorage',
      'pruneDockerSystem',
      'homeCaches',
      'wipeHomeCache',
    ],
  });
  app.service(servicePath).hooks({
    before: {
      all: [requireUser, requireAdmin],
    },
  });
}
