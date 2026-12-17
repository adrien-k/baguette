import { runDockerCommand } from './docker-session.js';

// `docker system df` walks every image layer and volume on the daemon, so
// under load (builds, prunes, other `df` calls) it can take far longer than
// a plain docker CLI call. Match the 120s budget used by the other docker
// helpers in docker-session.js instead of the old 30s, which misreported a
// busy-but-healthy daemon as "docker system timed out".
const DF_TIMEOUT_MS = 120_000;
const PRUNE_TIMEOUT_MS = 300_000;
export const DOCKER_DF_CACHE_TTL_MS = 60_000;

/** @type {null | { at: number, value: object }} */
let usageCache = null;
/** @type {null | Promise<object>} */
let inflightUsage = null;
// Bumped on every invalidation. A df flight that started before a prune
// captures the old generation and must neither repopulate the cache when
// it finishes nor be joined by callers that arrive after the prune.
let cacheGeneration = 0;

export function invalidateDockerDiskUsageCache() {
  usageCache = null;
  inflightUsage = null;
  cacheGeneration += 1;
}

const EMPTY_USAGE = {
  size_bytes: 0,
  reclaimable_bytes: 0,
  total_count: 0,
  active_count: 0,
};

const SIZE_UNITS = {
  B: 0,
  KB: 1,
  KIB: 1,
  MB: 2,
  MIB: 2,
  GB: 3,
  GIB: 3,
  TB: 4,
  TIB: 4,
  PB: 5,
  PIB: 5,
};

/** Parse Docker human sizes (`1.5GB`, `512MiB`, `12kB`) or a raw byte count. */
export function parseDockerByteSize(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  const text = String(value ?? '').trim();
  if (!text) return 0;
  const match = text.match(/^([0-9]*\.?[0-9]+)\s*([kKmMgGtTpP]?i?[bB])\b/);
  if (!match) {
    const n = Number(text);
    return Number.isFinite(n) ? Math.round(n) : 0;
  }
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  const power = SIZE_UNITS[unit];
  if (power == null || !Number.isFinite(amount)) return 0;
  const base = unit.includes('I') ? 1024 : 1000;
  return Math.round(amount * base ** power);
}

function parseJsonRows(stdout) {
  const trimmed = String(stdout ?? '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') return [parsed];
  } catch {
    // NDJSON from older `docker system df --format '{{json .}}'`
  }
  const rows = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    try {
      rows.push(JSON.parse(text));
    } catch {
      continue;
    }
  }
  return rows;
}

function rowUsage(row) {
  if (!row || typeof row !== 'object') return { ...EMPTY_USAGE };
  const total = Number(row.TotalCount ?? row.totalCount ?? 0);
  const active = Number(row.Active ?? row.active ?? 0);
  const reclaimableText = String(row.Reclaimable ?? row.reclaimable ?? '').split('(')[0];
  return {
    size_bytes: parseDockerByteSize(row.Size ?? row.size),
    reclaimable_bytes: parseDockerByteSize(reclaimableText),
    total_count: Number.isFinite(total) ? total : 0,
    active_count: Number.isFinite(active) ? active : 0,
  };
}

export function parseDockerSystemDf(stdout) {
  let images = { ...EMPTY_USAGE };
  let containers = { ...EMPTY_USAGE };
  for (const row of parseJsonRows(stdout)) {
    const type = String(row.Type ?? row.type ?? '').toLowerCase();
    if (type === 'images') images = rowUsage(row);
    else if (type === 'containers') containers = rowUsage(row);
  }
  return { images, containers };
}

export function parseDockerPruneReclaimed(stdout) {
  const match = String(stdout ?? '').match(/Total reclaimed space:\s*(\S+)/i);
  if (!match) return 0;
  return parseDockerByteSize(match[1]);
}

export async function dockerDiskUsage(run = runDockerCommand, { forceRefresh = false } = {}) {
  if (!forceRefresh && usageCache && Date.now() - usageCache.at < DOCKER_DF_CACHE_TTL_MS) {
    return usageCache.value;
  }
  // Single-flight: concurrent callers (several tabs, a refresh racing the
  // initial load) share one `docker system df` instead of stampeding the
  // daemon with parallel size walks.
  if (inflightUsage) return inflightUsage;
  const generation = cacheGeneration;
  const flight = (async () => {
    try {
      const { stdout } = await run(['system', 'df', '--format', '{{json .}}'], {
        timeout: DF_TIMEOUT_MS,
      });
      const value = { available: true, ...parseDockerSystemDf(stdout) };
      // Only cache if no prune/invalidation happened while this df ran;
      // otherwise the numbers describe the pre-prune daemon.
      if (generation === cacheGeneration) {
        usageCache = { at: Date.now(), value };
      }
      return value;
    } catch (err) {
      // Failures are not cached: a transient timeout (or a daemon that comes
      // back) should recover on the next call, not stay "unavailable" for
      // the whole TTL.
      return { available: false, error: err.message };
    }
  })();
  inflightUsage = flight;
  // Identity-guarded cleanup: a stale flight finishing late must not clear
  // a newer flight that started after an invalidation dropped this one.
  const clearInflight = () => {
    if (inflightUsage === flight) inflightUsage = null;
  };
  flight.then(clearInflight, clearInflight);
  return flight;
}

export async function dockerSystemPrune(run = runDockerCommand) {
  const { stdout, stderr } = await run(['system', 'prune', '-f'], {
    timeout: PRUNE_TIMEOUT_MS,
  });
  invalidateDockerDiskUsageCache();
  return {
    reclaimed_bytes: parseDockerPruneReclaimed(stdout),
    stdout,
    stderr,
  };
}
