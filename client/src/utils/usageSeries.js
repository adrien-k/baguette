/**
 * Chart-data helpers for the Usage page: they pivot the flat
 * (day, repo, agent_config_id, kind, model) breakdown rows into stacked series
 * along whichever dimension is being shown, and into a coarser table.
 *
 * The graph defaults to tokens (reported by both SDKs). It can also plot `cost_usd`
 * when the user toggles to spend; all agent SDKs use estimated cost from the model pricing table.
 */
import { formatAgentSdkDisplayName } from '@baguette/shared/agent-sdk-display.js';
import { normalizeUsageAgentType } from '@baguette/shared/usage-agent-type.js';
import { repoDisplayName } from './repoDisplayName.js';

/** The plotted metric. Rows written before the token columns existed count as 0. */
export function metricOf(row, metric = 'tokens') {
  if (metric === 'cost') return Number(row.cost_usd ?? 0);
  return row.total_tokens ?? 0;
}

export function formatMetric(value, metric = 'tokens') {
  return metric === 'cost' ? formatUsd(value) : formatTokens(value);
}

/** Compact token counts for axis and legend labels: 910, 12.3k, 4.1M. */
export function formatTokens(n) {
  const value = Number(n) || 0;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

/** Compact USD for the rare rows that actually carry a cost (Claude). */
export function formatUsd(n) {
  const value = Number(n) || 0;
  if (value <= 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 100) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(0)}`;
}

export const USAGE_DAY_OPTIONS = [7, 30, 90];
const DEFAULT_USAGE_DAYS = 30;

export function parseUsageDays(value) {
  const n = Number(value);
  return USAGE_DAY_OPTIONS.includes(n) ? n : DEFAULT_USAGE_DAYS;
}

function usageAgentTypeOf(row) {
  return normalizeUsageAgentType(row?.agent_type ?? row?.kind);
}

export const AGENT_TYPE_LABELS = {
  builder: 'Builder',
  reviewer: 'Reviewer',
  subagent: 'Subagent',
};

export function usageRepoLabel(fullName) {
  if (!fullName || fullName === '__global__') return 'Global';
  return repoDisplayName(fullName);
}

function usageRepoTitle(fullName) {
  if (!fullName || fullName === '__global__') return 'Global sessions';
  return fullName;
}

/** Usage rows store a model id (or nothing, on older turns). */
export function usageModelLabel(model) {
  return model || 'Unknown';
}

/** Sum `cost_usd` per model for session usage breakdown rows (session + review). */
export function summarizeCostByModel(breakdown) {
  if (!breakdown?.length) return [];
  const byModel = new Map();
  for (const row of breakdown) {
    const model = row.model || 'unknown';
    byModel.set(model, (byModel.get(model) ?? 0) + Number(row.cost_usd ?? 0));
  }
  return [...byModel.entries()]
    .map(([model, cost_usd]) => ({ model, cost_usd }))
    .filter((row) => row.cost_usd > 0)
    .sort((a, b) => b.cost_usd - a.cost_usd);
}

/** Session usage rows with positive cost, one entry per model and activity kind. */
/**
 * @param {Array<{ agent_type?: string, model?: string, cost_usd?: number|string }>} [breakdown]
 * @returns {Array<{ agent_type: string, model: string, cost_usd: number }>}
 */
export function listSessionCostLines(breakdown) {
  if (!breakdown?.length) return [];
  return breakdown
    .filter((row) => Number(row.cost_usd ?? 0) > 0)
    .map((row) => ({
      agent_type: usageAgentTypeOf(row),
      model: row.model || 'unknown',
      cost_usd: Number(row.cost_usd ?? 0),
    }))
    .sort((a, b) => b.cost_usd - a.cost_usd);
}

/** @param {Array<{ agent_id?: number, cost_usd?: number|string }>} [byAgent] */
export function usageCostByAgentId(byAgent) {
  const map = new Map();
  for (const row of byAgent ?? []) {
    if (row.agent_id == null) continue;
    const id = Number(row.agent_id);
    map.set(id, (map.get(id) ?? 0) + Number(row.cost_usd ?? 0));
  }
  return map;
}

/**
 * Per-agent cost for agents panel rows and composer chrome (parentheses, agent only).
 * @returns {string|null}
 */
export function formatAgentUsageCostLabel({ agentCost }) {
  const agent = Number(agentCost) || 0;
  if (agent <= 0) return null;
  return `(${formatUsd(agent)})`;
}

const EMPTY_USAGE_METRICS = {
  total_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd: 0,
};

function addUsageMetrics(acc, row) {
  acc.total_tokens += metricOf(row);
  acc.input_tokens += Number(row.input_tokens ?? 0);
  acc.output_tokens += Number(row.output_tokens ?? 0);
  acc.cache_read_tokens += Number(row.cache_read_tokens ?? 0);
  acc.cache_write_tokens += Number(row.cache_write_tokens ?? 0);
  acc.cost_usd += Number(row.cost_usd ?? 0);
  return acc;
}

// Categorical slots, assigned in fixed order and never cycled: the 9th series and
// beyond fold into "Other". Validated for the dark chart surface (zinc-900) against
// the lightness band, chroma floor, CVD separation and contrast.
/**
 * Chart series colors for the Usage graph. Charts stay on concrete steps (see
 * index.css note) but each series gets a lighter dark-mode step so bars keep
 * non-text contrast against zinc-950 instead of reading near-black.
 */
export const SERIES_COLORS = [
  'bg-amber-600 dark:bg-amber-400',
  'bg-sky-600 dark:bg-sky-400',
  'bg-emerald-600 dark:bg-emerald-400',
  'bg-violet-500 dark:bg-violet-400',
  'bg-rose-500 dark:bg-rose-400',
  'bg-fuchsia-500 dark:bg-fuchsia-400',
  'bg-lime-600 dark:bg-lime-400',
  'bg-cyan-600 dark:bg-cyan-400',
];
const OTHER_COLOR = 'bg-track';
export const OTHER_KEY = '__other__';

const AGENT_TYPE_COLORS = {
  builder: SERIES_COLORS[0],
  reviewer: SERIES_COLORS[2],
  subagent: SERIES_COLORS[4],
};

export const UNKNOWN_CONFIG_KEY = '__none__';

/** Display label for an agent configuration on the Usage page. */
export function usageConfigLabel(row) {
  if (row?.agent_config_label) return row.agent_config_label;
  if (row?.agent_config_id != null) return `Config ${row.agent_config_id}`;
  if (row?.agent_sdk) return `${formatAgentSdkDisplayName(row.agent_sdk)} (no config)`;
  return 'Unknown configuration';
}

export function usageConfigKey(row) {
  if (row?.agent_config_id != null) return String(row.agent_config_id);
  return UNKNOWN_CONFIG_KEY;
}

function usageUserKey(row) {
  return row?.user_id == null ? '' : String(row.user_id);
}

function usageUserLabel(row) {
  if (row?.username) return row.username;
  if (row?.user_id != null) return `User ${row.user_id}`;
  return 'Unknown user';
}

/** The last `count` UTC days, oldest first — `date(created_at)` on the server is UTC too. */
export function recentDays(count = DEFAULT_USAGE_DAYS) {
  const days = [];
  const n = Math.max(1, Number(count) || DEFAULT_USAGE_DAYS);
  for (let i = n - 1; i >= 0; i--) {
    days.push(new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  }
  return days;
}

export function sumBy(rows, pick, metric = 'tokens') {
  const totals = new Map();
  for (const row of rows) {
    const key = pick(row);
    totals.set(key, (totals.get(key) ?? 0) + metricOf(row, metric));
  }
  return totals;
}

/**
 * Turn the flat (day, repo, sdk, kind) rows into stacked series along one dimension.
 * Colour follows the repository itself (alphabetical slot) rather than its rank, so
 * re-sorting the legend by usage never repaints the bars.
 */
function rankedPaletteKeys(rows, pick, metric) {
  const ranked = [...sumBy(rows, pick, metric).entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => key);
  const named = ranked.slice(0, SERIES_COLORS.length);
  const colors = new Map([...named].sort().map((key, i) => [key, SERIES_COLORS[i]]));
  return { colors, otherCount: ranked.length - named.length };
}

export function buildSeries(rows, dimension, metric = 'tokens') {
  const { colors: repoColors, otherCount: otherRepoCount } = rankedPaletteKeys(
    rows,
    (r) => r.repo_full_name,
    metric
  );
  const { colors: modelColors, otherCount: otherModelCount } = rankedPaletteKeys(
    rows,
    (r) => r.model || '',
    metric
  );
  const { colors: configColors, otherCount: otherConfigCount } = rankedPaletteKeys(
    rows,
    (r) => usageConfigKey(r),
    metric
  );
  const { colors: userColors, otherCount: otherUserCount } = rankedPaletteKeys(
    rows,
    usageUserKey,
    metric
  );

  const configTitle = new Map();
  const userTitle = new Map();
  for (const r of rows) {
    const configKey = usageConfigKey(r);
    if (!configTitle.has(configKey)) configTitle.set(configKey, usageConfigLabel(r));
    const userKey = usageUserKey(r);
    if (!userTitle.has(userKey)) userTitle.set(userKey, usageUserLabel(r));
  }

  const keyOf = (r) => {
    if (dimension === 'config') {
      const key = usageConfigKey(r);
      return configColors.has(key) ? key : OTHER_KEY;
    }
    if (dimension === 'user') {
      const key = usageUserKey(r);
      return userColors.has(key) ? key : OTHER_KEY;
    }
    if (dimension === 'agent_type' || dimension === 'kind') return usageAgentTypeOf(r);
    if (dimension === 'model') {
      const model = r.model || '';
      return modelColors.has(model) ? model : OTHER_KEY;
    }
    return repoColors.has(r.repo_full_name) ? r.repo_full_name : OTHER_KEY;
  };

  const colorOf = (key) => {
    if (key === OTHER_KEY) return OTHER_COLOR;
    if (dimension === 'config') return configColors.get(key) ?? OTHER_COLOR;
    if (dimension === 'user') return userColors.get(key) ?? OTHER_COLOR;
    if (dimension === 'agent_type' || dimension === 'kind') {
      return AGENT_TYPE_COLORS[key] ?? OTHER_COLOR;
    }
    if (dimension === 'model') return modelColors.get(key) ?? OTHER_COLOR;
    return repoColors.get(key) ?? OTHER_COLOR;
  };

  const labelOf = (key) => {
    if (key === OTHER_KEY) {
      if (dimension === 'model') {
        const n = otherModelCount;
        return `Other (${n} ${n === 1 ? 'model' : 'models'})`;
      }
      if (dimension === 'config') {
        const n = otherConfigCount;
        return `Other (${n} ${n === 1 ? 'config' : 'configs'})`;
      }
      if (dimension === 'user') {
        const n = otherUserCount;
        return `Other (${n} ${n === 1 ? 'user' : 'users'})`;
      }
      return `Other (${otherRepoCount} ${otherRepoCount === 1 ? 'repo' : 'repos'})`;
    }
    if (dimension === 'config') return configTitle.get(key) ?? key;
    if (dimension === 'user') return userTitle.get(key) ?? key;
    if (dimension === 'agent_type' || dimension === 'kind') {
      return AGENT_TYPE_LABELS[key] ?? key;
    }
    if (dimension === 'model') return usageModelLabel(key);
    return usageRepoLabel(key);
  };

  // The label is shortened for display (`repoDisplayName` drops the owner), so carry the
  // full name along for the tooltip that a truncated legend entry needs.
  const titleOf = (key) => {
    if (dimension === 'repo' && key !== OTHER_KEY) return usageRepoTitle(key);
    if (dimension === 'model' && key !== OTHER_KEY) return key || usageModelLabel(key);
    return labelOf(key);
  };

  const series = [...sumBy(rows, keyOf, metric).entries()]
    // Biggest first, so the tallest block sits at the bottom of every column; "Other" last.
    .sort((a, b) => (a[0] === OTHER_KEY) - (b[0] === OTHER_KEY) || b[1] - a[1])
    .map(([key, total]) => ({
      key,
      total,
      color: colorOf(key),
      label: labelOf(key),
      title: titleOf(key),
    }));

  const byDay = new Map();
  for (const row of rows) {
    if (!byDay.has(row.day)) byDay.set(row.day, new Map());
    const day = byDay.get(row.day);
    day.set(keyOf(row), (day.get(keyOf(row)) ?? 0) + metricOf(row, metric));
  }

  return { series, byDay };
}

function usageDimensionKey(row, dimension) {
  if (dimension === 'user') return usageUserKey(row);
  if (dimension === 'model') return row.model || '';
  if (dimension === 'agent_type') return usageAgentTypeOf(row);
  return row.repo_full_name || '';
}

/**
 * Collapse daily rows into one line per group-by dimension (repo, user, model, or agent type).
 * `{ byModel: true }` is treated as `dimension: 'model'` for older callers.
 */
export function aggregateUsage(rows, { dimension = 'repo', byModel = false } = {}) {
  const groupDimension = byModel ? 'model' : dimension;
  const totals = new Map();
  for (const row of rows) {
    const agent_type = usageAgentTypeOf(row);
    const model = row.model || '';
    const key = usageDimensionKey(row, groupDimension);
    const prev = totals.get(key) ?? {
      dimension: groupDimension,
      group_key: key,
      repo_full_name: row.repo_full_name,
      user_id: row.user_id ?? null,
      username: row.username ?? null,
      agent_config_id: row.agent_config_id ?? null,
      agent_config_label: row.agent_config_label ?? null,
      agent_sdk: row.agent_sdk,
      agent_type,
      model,
      ...EMPTY_USAGE_METRICS,
    };
    addUsageMetrics(prev, row);
    totals.set(key, prev);
  }
  return [...totals.values()].sort(
    (a, b) => b.total_tokens - a.total_tokens || b.cost_usd - a.cost_usd
  );
}

export function usageGroupLabel(row, dimension = row?.dimension || 'repo') {
  if (dimension === 'user') return usageUserLabel(row);
  if (dimension === 'model') return usageModelLabel(row?.model);
  if (dimension === 'agent_type') {
    return AGENT_TYPE_LABELS[row?.agent_type] ?? row?.agent_type ?? 'Unknown';
  }
  return usageRepoLabel(row?.repo_full_name);
}

export function usageGroupTitle(row, dimension = row?.dimension || 'repo') {
  if (dimension === 'user') return usageUserLabel(row);
  if (dimension === 'model') return row?.model || usageModelLabel(row?.model);
  if (dimension === 'agent_type') return usageGroupLabel(row, dimension);
  return usageRepoTitle(row?.repo_full_name);
}

export function usageDimensionHeading(dimension) {
  if (dimension === 'user') return 'By user';
  if (dimension === 'model') return 'By model';
  if (dimension === 'agent_type') return 'By agent type';
  return 'By repository';
}

const USAGE_GROUP_DIMENSIONS = [
  { key: 'user', label: 'By user' },
  { key: 'model', label: 'By model' },
  { key: 'repo', label: 'By repo' },
  { key: 'agent_type', label: 'By agent' },
];

export function availableUsageDimensions(rows) {
  const data = rows ?? [];
  return USAGE_GROUP_DIMENSIONS.filter((d) => {
    if (d.key === 'repo') return sumBy(data, (r) => r.repo_full_name).size > 1;
    if (d.key === 'user') return sumBy(data, usageUserKey).size > 1;
    if (d.key === 'model') return sumBy(data, (r) => r.model || '').size >= 1;
    if (d.key === 'agent_type') return sumBy(data, (r) => r.agent_type || 'builder').size > 1;
    return false;
  });
}

export function resolveUsageDimension(rows, dimension) {
  const options = availableUsageDimensions(rows);
  if (options.some((d) => d.key === dimension)) return dimension;
  return options[0]?.key ?? 'repo';
}

export function sumUsageMetrics(rows) {
  return rows.reduce((acc, row) => addUsageMetrics(acc, row), { ...EMPTY_USAGE_METRICS });
}
