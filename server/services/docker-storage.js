import { runDockerCommand } from './docker-session.js';

const DF_TIMEOUT_MS = 30_000;
const PRUNE_TIMEOUT_MS = 300_000;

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

export async function dockerDiskUsage(run = runDockerCommand) {
  try {
    const { stdout } = await run(['system', 'df', '--format', '{{json .}}'], {
      timeout: DF_TIMEOUT_MS,
    });
    return { available: true, ...parseDockerSystemDf(stdout) };
  } catch (err) {
    return { available: false, error: err.message };
  }
}

export async function dockerSystemPrune(run = runDockerCommand) {
  const { stdout, stderr } = await run(['system', 'prune', '-f'], {
    timeout: PRUNE_TIMEOUT_MS,
  });
  return {
    reclaimed_bytes: parseDockerPruneReclaimed(stdout),
    stdout,
    stderr,
  };
}
