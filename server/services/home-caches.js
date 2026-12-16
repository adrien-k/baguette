import { lstat, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { directorySize } from './storage-hygiene.js';

/**
 * Known toolchain caches under the process home directory.
 * Paths are relative to `$HOME`. Install bins (Cargo `bin`, mise shims) are omitted.
 */
export const HOME_CACHE_CATALOG = [
  {
    id: 'mise',
    label: 'mise',
    paths: [
      '.cache/mise',
      '.local/share/mise/cache',
      '.local/share/mise/downloads',
      '.local/share/mise/installs',
    ],
  },
  { id: 'npm', label: 'npm', paths: ['.npm'] },
  {
    id: 'yarn',
    label: 'Yarn',
    paths: ['.cache/yarn', '.yarn/cache', '.yarn/berry/cache'],
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    paths: ['.local/share/pnpm/store', '.cache/pnpm'],
  },
  { id: 'pip', label: 'pip', paths: ['.cache/pip'] },
  { id: 'uv', label: 'uv', paths: ['.cache/uv'] },
  { id: 'poetry', label: 'Poetry', paths: ['.cache/pypoetry'] },
  { id: 'cargo', label: 'Cargo', paths: ['.cargo/registry', '.cargo/git'] },
  {
    id: 'rustup',
    label: 'Rustup',
    paths: ['.rustup/toolchains', '.rustup/downloads', '.rustup/tmp'],
  },
  { id: 'go', label: 'Go modules', paths: ['go/pkg/mod', 'go/pkg/sumdb'] },
  { id: 'bundler', label: 'Bundler', paths: ['.bundle/cache'] },
  {
    id: 'composer',
    label: 'Composer',
    paths: ['.composer/cache', '.cache/composer'],
  },
  { id: 'gradle', label: 'Gradle', paths: ['.gradle/caches'] },
  { id: 'maven', label: 'Maven', paths: ['.m2/repository'] },
  { id: 'nuget', label: 'NuGet', paths: ['.nuget/packages'] },
  { id: 'gem', label: 'RubyGems', paths: ['.gem/cache', '.local/share/gem/cache'] },
  { id: 'playwright', label: 'Playwright', paths: ['.cache/ms-playwright'] },
];

function stripTrailingSep(value) {
  if (value.length > 1 && (value.endsWith('/') || value.endsWith(path.sep))) {
    return value.replace(/[\\/]+$/, '');
  }
  return value;
}

export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function catalogById(id) {
  return HOME_CACHE_CATALOG.find((entry) => entry.id === id) ?? null;
}

/**
 * Resolve a catalog-relative path under `home`. Rejects absolute paths, `..`,
 * and anything that is the home directory itself.
 */
export function resolveHomeCachePath(home, relativePath) {
  const root = stripTrailingSep(path.resolve(home));
  if (typeof relativePath !== 'string' || relativePath === '') {
    throw new Error('Cache path is required');
  }
  if (path.isAbsolute(relativePath) || relativePath.includes('\0')) {
    throw new Error('Cache path must be relative to the home directory');
  }
  const resolved = stripTrailingSep(path.resolve(root, relativePath));
  if (resolved === root || !isInside(root, resolved)) {
    throw new Error('Refusing a cache path outside the home directory');
  }
  return resolved;
}

async function realpathIfExists(target) {
  try {
    return await realpath(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function assertSafeCacheTarget(home, dataDir, target) {
  const homeReal = await realpath(home);
  const targetReal = await realpathIfExists(target);
  if (!targetReal) return null;
  if (targetReal === homeReal || !isInside(homeReal, targetReal)) {
    throw new Error('Refusing a cache path outside the home directory');
  }
  if (dataDir) {
    let dataReal = null;
    try {
      dataReal = await realpath(dataDir);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (dataReal && (targetReal === dataReal || isInside(dataReal, targetReal))) {
      throw new Error('Refusing to delete a path inside the data directory');
    }
  }
  return targetReal;
}

async function pathPresent(target) {
  try {
    const st = await lstat(target);
    return st.isDirectory() || st.isSymbolicLink() || st.isFile();
  } catch {
    return false;
  }
}

export async function scanHomeCaches({ home = os.homedir(), dataDir } = {}) {
  const root = stripTrailingSep(path.resolve(home));
  const caches = [];
  for (const entry of HOME_CACHE_CATALOG) {
    const resolvedPaths = [];
    let sizeBytes = 0;
    let present = false;
    for (const relativePath of entry.paths) {
      const target = resolveHomeCachePath(root, relativePath);
      if (!(await pathPresent(target))) continue;
      let safe;
      try {
        safe = await assertSafeCacheTarget(root, dataDir, target);
      } catch {
        continue;
      }
      if (!safe) continue;
      present = true;
      resolvedPaths.push(relativePath);
      sizeBytes += await directorySize(target);
    }
    if (!present) continue;
    caches.push({
      id: entry.id,
      label: entry.label,
      paths: resolvedPaths,
      size_bytes: sizeBytes,
    });
  }
  let totalBytes = 0;
  for (const cache of caches) totalBytes += cache.size_bytes;
  return { home: root, total_bytes: totalBytes, caches };
}

export async function wipeHomeCache({ id, home = os.homedir(), dataDir } = {}) {
  const entry = catalogById(id);
  if (!entry) {
    throw new Error(`Unknown home cache "${id}"`);
  }
  const root = stripTrailingSep(path.resolve(home));
  const deletedPaths = [];
  let freedBytes = 0;
  for (const relativePath of entry.paths) {
    const target = resolveHomeCachePath(root, relativePath);
    const safe = await assertSafeCacheTarget(root, dataDir, target);
    if (!safe) continue;
    const sizeBytes = await directorySize(safe);
    await rm(safe, { recursive: true, force: true });
    deletedPaths.push(safe);
    freedBytes += sizeBytes;
  }
  return {
    id: entry.id,
    deleted_count: deletedPaths.length,
    freed_bytes: freedBytes,
    deleted_paths: deletedPaths,
  };
}

export async function wipeAllHomeCaches({ home = os.homedir(), dataDir } = {}) {
  const scan = await scanHomeCaches({ home, dataDir });
  const results = [];
  let freedBytes = 0;
  for (const cache of scan.caches) {
    const wiped = await wipeHomeCache({ id: cache.id, home, dataDir });
    results.push(wiped);
    freedBytes += wiped.freed_bytes;
  }
  return {
    deleted_count: results.reduce((sum, row) => sum + row.deleted_count, 0),
    freed_bytes: freedBytes,
    caches: results,
  };
}
