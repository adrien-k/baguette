import path from 'node:path';
import { BadRequest, NotFound } from 'feathers/errors';
import { DATA_DIR, resolveDataDirRelativePath } from '../../config.js';
import logger from '../../logger.js';
import { requireAdmin, requireUser } from './hooks.js';
import {
  findOrphanSessionDirs,
  pruneOldEventLogs,
  pruneOrphanWorktreeDirs,
} from '../storage-hygiene.js';

const MS_PER_DAY = 86_400_000;

function timestampMs(value) {
  if (value == null) return NaN;
  if (value instanceof Date) return value.getTime();
  const text = String(value).trim();
  if (!text) return NaN;
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed)) return parsed;
  return Date.parse(`${text.replace(' ', 'T')}Z`);
}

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

function parseOlderThanDays(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value;
  throw new BadRequest('older_than_days must be an integer >= 1');
}

function parseRetentionDays(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value;
  throw new BadRequest(`${field} must be null or an integer >= 1`);
}

function storedDays(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  return n;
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

  async get() {
    throw new NotFound();
  }

  async _activeProtectionPaths() {
    const sessions = await this.db('sessions').select('session_path').whereNull('archived_at');
    const agents = await this.db('agents')
      .join('sessions', 'sessions.id', 'agents.session_id')
      .whereNull('sessions.archived_at')
      .whereNotNull('agents.worktree_path')
      .select('agents.worktree_path');

    const activeSessionDirs = [];
    for (const row of sessions) {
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

  async _sessionDirs() {
    const rows = await this.db('sessions').select('session_path').whereNotNull('session_path');
    const dirs = [];
    for (const row of rows) {
      const dir = sessionDirFromStoredPath(row.session_path, this.dataDir);
      if (dir) dirs.push(dir);
    }
    return dirs;
  }

  async _retentionRow() {
    const existing = await this.db('instance_settings').where({ id: 1 }).first();
    if (existing) return existing;
    await this.db('instance_settings').insert({ id: 1 });
    return this.db('instance_settings').where({ id: 1 }).first();
  }

  _retentionShape(row) {
    return {
      auto_archive_merged_days: storedDays(row?.auto_archive_merged_days),
      event_log_retention_days: storedDays(row?.event_log_retention_days),
    };
  }

  async retentionSettings() {
    return this._retentionShape(await this._retentionRow());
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
    const retention = this._retentionShape(await this._retentionRow());
    return {
      cached: scan.cached,
      computed_at: scan.computed_at,
      total_bytes: scan.total_bytes,
      database_bytes: scan.database_bytes,
      images_bytes: scan.images_bytes,
      session_files_bytes: scan.session_files_bytes,
      agent_events_bytes: scan.agent_events_bytes,
      repos_bytes: scan.repos_bytes,
      repos: scan.repos.map((repo) => ({
        name: repo.name,
        total_bytes: repo.total_bytes,
        session_count: repo.sessions.length,
        orphan_count: orphanCountByRepo.get(repo.name) ?? 0,
      })),
      orphans,
      retention,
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

  async pruneEventLogs(data) {
    const olderThanDays = parseOlderThanDays(data?.older_than_days);
    const sessionDirs = await this._sessionDirs();
    return pruneOldEventLogs({
      dataDir: this.dataDir,
      sessionDirs,
      olderThanDays,
    });
  }

  async updateRetentionSettings(data) {
    const autoArchive = parseRetentionDays(
      data?.auto_archive_merged_days,
      'auto_archive_merged_days'
    );
    const eventLogs = parseRetentionDays(
      data?.event_log_retention_days,
      'event_log_retention_days'
    );
    await this._retentionRow();
    await this.db('instance_settings').where({ id: 1 }).update({
      auto_archive_merged_days: autoArchive,
      event_log_retention_days: eventLogs,
      updated_at: new Date().toISOString(),
    });
    const row = await this.db('instance_settings').where({ id: 1 }).first();
    return this._retentionShape(row);
  }

  async runHousekeeping() {
    const retention = this._retentionShape(await this._retentionRow());
    let eventLogs = null;
    if (retention.event_log_retention_days != null && retention.event_log_retention_days >= 1) {
      eventLogs = await this.pruneEventLogs({
        older_than_days: retention.event_log_retention_days,
      });
    }

    let archivedCount = 0;
    if (retention.auto_archive_merged_days != null && retention.auto_archive_merged_days >= 1) {
      const cutoff = Date.now() - retention.auto_archive_merged_days * MS_PER_DAY;
      const rows = await this.db('sessions')
        .select('id', 'user_id', 'updated_at', 'created_at')
        .whereNull('archived_at')
        .where({ pr_status: 'merged' });
      for (const row of rows) {
        const stamp = timestampMs(row.updated_at ?? row.created_at);
        if (!Number.isFinite(stamp) || stamp >= cutoff) continue;
        try {
          await this.app.service('sessions').archive(row.id, {
            provider: undefined,
            user: { id: row.user_id },
          });
          archivedCount += 1;
        } catch (err) {
          logger.error({ err, session_id: row.id }, 'Failed to auto-archive merged session');
        }
      }
    }

    return {
      event_logs: eventLogs,
      archived_count: archivedCount,
    };
  }
}

export function registerSystemMaintenanceService(
  app,
  servicePath = 'system-maintenance',
  { dataDir } = {}
) {
  app.use(servicePath, new SystemMaintenanceService({ Model: app.get('db'), dataDir }), {
    methods: [
      'retentionSettings',
      'storageBreakdown',
      'pruneOrphanWorktrees',
      'pruneEventLogs',
      'updateRetentionSettings',
      'runHousekeeping',
    ],
  });
  app.service(servicePath).hooks({
    before: {
      all: [requireUser, requireAdmin],
    },
  });
}
