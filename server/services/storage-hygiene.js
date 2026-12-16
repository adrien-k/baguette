/**
 * Filesystem-only storage scan and cleanup.
 * No database access — callers pass active session and worktree paths in.
 */
import { spawn } from 'node:child_process';
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const DIR_WALK_CONCURRENCY = 16;
const TREE_SIZE_CONCURRENCY = 8;
export const STORAGE_CACHE_TTL_MS = 60_000;
const MS_PER_DAY = 86_400_000;
const EVENT_LOG_NAME = /^(chat|review)-[A-Za-z0-9_-]+\.jsonl$/;
const SQLITE_FILES = ['baguette.sqlite3', 'baguette.sqlite3-wal', 'baguette.sqlite3-shm'];
const FIND_TIMEOUT_MS = 300_000;

/** @type {null | { key: string, at: number, value: object }} */
let storageCache = null;
/** @type {Map<string, Promise<object>>} */
const inflightScans = new Map();
let findPrintfAvailable = true;

export function invalidateStorageCache() {
  storageCache = null;
}

function stripTrailingSep(value) {
  if (value.length > 1 && (value.endsWith('/') || value.endsWith(path.sep))) {
    return value.replace(/[\\/]+$/, '');
  }
  return value;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

/**
 * Active session directory: the path itself, or its parent when it is a
 * `worktree` checkout (`…/sessions/<dir>/worktree`).
 */
function sessionDirFromPath(sessionPath) {
  if (sessionPath == null || sessionPath === '') return null;
  const resolved = stripTrailingSep(path.resolve(String(sessionPath)));
  if (path.basename(resolved) === 'worktree') return path.dirname(resolved);
  return resolved;
}

function normalizePathList(values) {
  const out = [];
  const list = values instanceof Set ? [...values] : (values ?? []);
  for (const value of list) {
    if (value == null || value === '') continue;
    out.push(stripTrailingSep(path.resolve(String(value))));
  }
  return out;
}

async function mapPool(items, limit, mapper) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let next = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await mapper(items[index], index);
      }
    })
  );
  return results;
}

async function readTreeEntries(dir) {
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const entries = await Promise.all(
    dirents.map(async (dirent) => {
      const full = path.join(dir, dirent.name);
      try {
        if (dirent.isSymbolicLink()) {
          const st = await lstat(full);
          return { kind: 'file', path: full, size: st.size };
        }
        if (dirent.isDirectory()) {
          return { kind: 'dir', path: full, size: 0 };
        }
        if (dirent.isFile()) {
          const st = await lstat(full);
          return { kind: 'file', path: full, size: st.size };
        }
      } catch {
        return null;
      }
      return null;
    })
  );
  return entries.filter(Boolean);
}

/** Bounded directory walk. Slots are not held across child reads, so the pool cannot deadlock. */
async function walkDirectorySize(root) {
  let total = 0;
  const queue = [root];
  let index = 0;
  let active = 0;

  await new Promise((resolve) => {
    const launch = () => {
      while (active < DIR_WALK_CONCURRENCY && index < queue.length) {
        const dir = queue[index];
        index += 1;
        active += 1;
        readTreeEntries(dir)
          .then((entries) => {
            for (const entry of entries) {
              if (entry.kind === 'dir') queue.push(entry.path);
              else total += entry.size;
            }
          })
          .finally(() => {
            active -= 1;
            if (index >= queue.length && active === 0) resolve();
            else launch();
          });
      }
      if (index >= queue.length && active === 0) resolve();
    };
    launch();
  });

  return total;
}

function findDirectorySize(root) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'find',
      [root, '(', '-type', 'f', '-o', '-type', 'l', ')', '-printf', '%s\n'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let total = 0;
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('find timed out'));
    }, FIND_TIMEOUT_MS);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const part of parts) {
        const n = Number(part);
        if (Number.isFinite(n)) total += n;
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buf) {
        const n = Number(buf);
        if (Number.isFinite(n)) total += n;
      }
      if (/printf|unknown predicate|illegal option/i.test(stderr)) {
        reject(new Error(stderr.trim() || `find exited ${code}`));
        return;
      }
      // GNU find exits 1 when some entries are unreadable; keep the partial sum.
      if (code === 0 || code === 1) {
        resolve(total);
        return;
      }
      reject(new Error(stderr.trim() || `find exited ${code}`));
    });
  });
}

async function directorySize(root) {
  try {
    const st = await lstat(root);
    if (st.isSymbolicLink() || st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
  } catch {
    return 0;
  }
  if (findPrintfAvailable) {
    try {
      return await findDirectorySize(root);
    } catch (err) {
      if (
        err?.code === 'ENOENT' ||
        /printf|unknown predicate|illegal option/i.test(err?.message ?? '')
      ) {
        findPrintfAvailable = false;
      }
    }
  }
  return walkDirectorySize(root);
}

async function fileSize(filePath) {
  try {
    const st = await lstat(filePath);
    if (!st.isFile()) return 0;
    return st.size;
  } catch {
    return 0;
  }
}

async function listSessionRecords(sessionsRoot) {
  let sessionDirents = [];
  try {
    sessionDirents = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirs = sessionDirents.filter((dirent) => !dirent.isSymbolicLink() && dirent.isDirectory());
  const sessions = await mapPool(dirs, TREE_SIZE_CONCURRENCY, async (sessionDirent) => {
    const sessionPath = path.join(sessionsRoot, sessionDirent.name);
    let st;
    try {
      st = await lstat(sessionPath);
    } catch {
      return null;
    }
    return {
      path: sessionPath,
      session_dir: sessionDirent.name,
      size_bytes: 0,
      mtime_iso: new Date(st.mtimeMs).toISOString(),
    };
  });
  return sessions.filter(Boolean).sort((a, b) => a.session_dir.localeCompare(b.session_dir));
}

async function listRepoRecords(dataDir) {
  const reposRoot = path.join(dataDir, 'repos');
  let repoDirents;
  try {
    repoDirents = await readdir(reposRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirs = repoDirents.filter((dirent) => !dirent.isSymbolicLink() && dirent.isDirectory());
  const repos = await mapPool(dirs, TREE_SIZE_CONCURRENCY, async (repoDirent) => {
    const repoPath = path.join(reposRoot, repoDirent.name);
    const [sessions, totalBytes] = await Promise.all([
      listSessionRecords(path.join(repoPath, 'sessions')),
      directorySize(repoPath),
    ]);
    return {
      name: repoDirent.name,
      total_bytes: totalBytes,
      sessions,
    };
  });

  repos.sort((a, b) => a.name.localeCompare(b.name));
  return repos;
}

async function computeStorage(dataDir) {
  const [repos, sqliteSizes, imagesBytes, sessionFilesBytes, agentEventsBytes] = await Promise.all([
    listRepoRecords(dataDir),
    Promise.all(SQLITE_FILES.map((name) => fileSize(path.join(dataDir, name)))),
    directorySize(path.join(dataDir, 'images')),
    directorySize(path.join(dataDir, 'session-files')),
    directorySize(path.join(dataDir, 'agent-events')),
  ]);
  let reposBytes = 0;
  for (const repo of repos) reposBytes += repo.total_bytes;
  const databaseBytes = sqliteSizes.reduce((sum, size) => sum + size, 0);

  return {
    computed_at: new Date().toISOString(),
    database_bytes: databaseBytes,
    images_bytes: imagesBytes,
    session_files_bytes: sessionFilesBytes,
    agent_events_bytes: agentEventsBytes,
    repos_bytes: reposBytes,
    total_bytes: databaseBytes + imagesBytes + sessionFilesBytes + agentEventsBytes + reposBytes,
    repos,
  };
}

/**
 * @param {string} dataDir
 * @param {{ forceRefresh?: boolean }} [opts]
 */
export async function scanStorage(dataDir, { forceRefresh = false } = {}) {
  const key = path.resolve(dataDir);
  const now = Date.now();
  if (
    !forceRefresh &&
    storageCache &&
    storageCache.key === key &&
    now - storageCache.at < STORAGE_CACHE_TTL_MS
  ) {
    return { ...storageCache.value, repos: storageCache.value.repos, cached: true };
  }

  let pending = inflightScans.get(key);
  if (!pending) {
    pending = computeStorage(key)
      .then((value) => {
        storageCache = { key, at: Date.now(), value };
        return value;
      })
      .finally(() => {
        if (inflightScans.get(key) === pending) inflightScans.delete(key);
      });
    inflightScans.set(key, pending);
  }

  const value = await pending;
  return { ...value, repos: value.repos, cached: false };
}

function isProtectedSessionDir(sessionPath, activeDirs, worktreePaths) {
  if (activeDirs.has(sessionPath)) return true;
  for (const worktreePath of worktreePaths) {
    if (isInside(sessionPath, worktreePath)) return true;
  }
  return false;
}

/**
 * Session folders under `DATA_DIR/repos/<repo>/sessions/<dir>` that match neither
 * an active session directory nor a directory that contains an active worktree.
 *
 * @param {{ dataDir: string, activeSessionDirs?: Iterable<string>, activeWorktreePaths?: Iterable<string>, forceRefresh?: boolean }} opts
 */
export async function findOrphanSessionDirs({
  dataDir,
  activeSessionDirs,
  activeWorktreePaths,
  forceRefresh = false,
}) {
  const scan = await scanStorage(dataDir, { forceRefresh });
  const activeDirs = new Set();
  for (const value of normalizePathList(activeSessionDirs)) {
    const dir = sessionDirFromPath(value);
    if (dir) activeDirs.add(dir);
  }
  const worktreePaths = normalizePathList(activeWorktreePaths);
  const orphans = [];
  for (const repo of scan.repos) {
    for (const session of repo.sessions) {
      if (isProtectedSessionDir(session.path, activeDirs, worktreePaths)) continue;
      orphans.push({
        path: session.path,
        repo_name: repo.name,
        session_dir: session.session_dir,
        size_bytes: session.size_bytes,
        mtime_iso: session.mtime_iso,
      });
    }
  }
  await mapPool(orphans, TREE_SIZE_CONCURRENCY, async (orphan) => {
    orphan.size_bytes = await directorySize(orphan.path);
    return orphan;
  });
  return { scan, orphans };
}

function isSafeSegment(name) {
  if (!name || name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  return true;
}

function assertSafeSessionDir(dataDir, candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new Error('Refusing to delete an invalid worktree path');
  }
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) {
    throw new Error('Refusing to delete a path that contains traversal');
  }
  const resolved = path.resolve(candidate);
  if (resolved === dataDir) {
    throw new Error('Refusing to delete the data directory');
  }
  const rel = path.relative(dataDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Refusing to delete a path outside the data directory');
  }
  const parts = rel.split(path.sep).filter((part) => part !== '');
  const repoRoot = path.join(dataDir, 'repos', parts[1] ?? '');
  if (resolved === repoRoot) {
    throw new Error('Refusing to delete a repository root');
  }
  if (parts.length !== 4 || parts[0] !== 'repos' || parts[2] !== 'sessions') {
    throw new Error('Refusing to delete a path that is not a session directory');
  }
  if (!isSafeSegment(parts[1]) || !isSafeSegment(parts[3])) {
    throw new Error('Refusing to delete a path that is not a session directory');
  }
  return resolved;
}

/**
 * Delete orphan session directories that resolve directly to
 * `DATA_DIR/repos/<repo>/sessions/<dir>`.
 *
 * @param {{ dataDir: string, orphanPaths?: string[] }} opts
 */
export async function pruneOrphanWorktreeDirs({ dataDir, orphanPaths }) {
  const root = path.resolve(dataDir);
  const safePaths = [];
  for (const candidate of orphanPaths ?? []) {
    safePaths.push(assertSafeSessionDir(root, candidate));
  }

  const deletedPaths = [];
  let freedBytes = 0;
  for (const target of safePaths) {
    let st;
    try {
      st = await lstat(target);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    if (!st.isDirectory()) {
      throw new Error('Refusing to delete a path that is not a directory');
    }
    const sizeBytes = await directorySize(target);
    await rm(target, { recursive: true, force: true });
    deletedPaths.push(target);
    freedBytes += sizeBytes;
  }

  invalidateStorageCache();
  return {
    deleted_count: deletedPaths.length,
    freed_bytes: freedBytes,
    deleted_paths: deletedPaths,
  };
}

async function eventLogDirectories(dataDir, sessionDirs) {
  const dirs = [];
  const globalRoot = path.resolve(dataDir, 'agent-events');
  let children = [];
  try {
    children = await readdir(globalRoot, { withFileTypes: true });
  } catch {
    children = [];
  }
  for (const child of children) {
    if (child.isSymbolicLink() || !child.isDirectory()) continue;
    const childPath = path.join(globalRoot, child.name);
    dirs.push(childPath);
    dirs.push(path.join(childPath, 'agent-events'));
  }

  const root = path.resolve(dataDir);
  for (const sessionDir of sessionDirs ?? []) {
    if (typeof sessionDir !== 'string' || sessionDir === '') continue;
    const resolved = path.resolve(sessionDir);
    if (!isInside(root, resolved)) continue;
    dirs.push(path.join(resolved, 'agent-events'));
  }
  return dirs;
}

/**
 * Delete `chat-*.jsonl` / `review-*.jsonl` event logs older than `olderThanDays`.
 *
 * @param {{ dataDir: string, sessionDirs?: string[], olderThanDays: number }} opts
 */
export async function pruneOldEventLogs({ dataDir, sessionDirs, olderThanDays }) {
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0) {
    throw new Error('olderThanDays must be a finite number of days');
  }
  const cutoff = Date.now() - olderThanDays * MS_PER_DAY;
  const dirs = await eventLogDirectories(dataDir, sessionDirs);
  let deletedCount = 0;
  let freedBytes = 0;

  for (const dir of dirs) {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink() || !dirent.isFile()) continue;
      if (!EVENT_LOG_NAME.test(dirent.name)) continue;
      const full = path.join(dir, dirent.name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.mtimeMs >= cutoff) continue;
      await rm(full, { force: true });
      deletedCount += 1;
      freedBytes += st.size;
    }
  }

  invalidateStorageCache();
  return { deleted_count: deletedCount, freed_bytes: freedBytes };
}
