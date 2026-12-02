import { describe, it, expect } from 'vitest';
import {
  aggregateUsage,
  availableUsageDimensions,
  buildSeries,
  formatTokens,
  formatUsd,
  recentDays,
  sumBy,
  sumUsageMetrics,
  SERIES_COLORS,
  OTHER_KEY,
  listSessionCostLines,
  formatAgentUsageCostLabel,
  summarizeCostByModel,
  usageConfigKey,
  usageConfigLabel,
  usageModelLabel,
  usageRepoLabel,
  UNKNOWN_CONFIG_KEY,
} from '../usageSeries.js';

const row = (day, repo, configId, tokens, { label = null, sdk = 'claude' } = {}) => ({
  day,
  repo_full_name: repo,
  agent_config_id: configId,
  agent_config_label: label,
  agent_sdk: sdk,
  cost_usd: 0,
  total_tokens: tokens,
});

const rows = [
  row('2026-09-20', 'acme/alpha', 1, 3, { label: 'Claude prod' }),
  row('2026-09-20', 'acme/alpha', 2, 1, { label: 'Cursor prod', sdk: 'cursor' }),
  row('2026-09-20', 'acme/beta', 1, 8, { label: 'Claude prod' }),
  row('2026-09-21', 'acme/alpha', 1, 2, { label: 'Claude prod' }),
];

describe('sumBy', () => {
  it('totals rows per key', () => {
    expect([...sumBy(rows, (r) => usageConfigKey(r))]).toEqual([
      ['1', 13],
      ['2', 1],
    ]);
  });

  // Rows written before the token columns existed, and Cursor rows from before
  // usage was recorded, carry no token count at all.
  it('counts rows with no token column as zero', () => {
    const legacy = [{ day: '2026-09-20', repo_full_name: 'acme/alpha', agent_sdk: 'claude' }];
    expect([...sumBy(legacy, (r) => usageConfigKey(r))]).toEqual([[UNKNOWN_CONFIG_KEY, 0]]);
  });
});

describe('formatTokens', () => {
  it('scales to k and M, keeping one decimal only where it reads', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(910)).toBe('910');
    expect(formatTokens(1_200)).toBe('1.2k');
    expect(formatTokens(12_300)).toBe('12k');
    expect(formatTokens(4_100_000)).toBe('4.1M');
    expect(formatTokens(41_000_000)).toBe('41M');
  });

  it('treats a missing count as zero', () => {
    expect(formatTokens(undefined)).toBe('0');
  });
});

describe('buildSeries by repo', () => {
  it('builds one series per repo, largest first', () => {
    const { series } = buildSeries(rows, 'repo');
    expect(series.map((s) => [s.key, s.total])).toEqual([
      ['acme/beta', 8],
      ['acme/alpha', 6], // 3 + 1 + 2
    ]);
  });

  it('keeps the full repo name as the title behind the shortened label', () => {
    const { series } = buildSeries(rows, 'repo');
    expect(series.map((s) => [s.label, s.title])).toEqual([
      ['beta', 'acme/beta'],
      ['alpha', 'acme/alpha'],
    ]);
  });

  it('splits each day across repos', () => {
    const { byDay } = buildSeries(rows, 'repo');
    expect([...byDay.get('2026-09-20')]).toEqual([
      ['acme/alpha', 4],
      ['acme/beta', 8],
    ]);
    expect([...byDay.get('2026-09-21')]).toEqual([['acme/alpha', 2]]);
  });

  it('gives a repo the same colour regardless of how it ranks', () => {
    const colorOf = (data, repo) =>
      buildSeries(data, 'repo').series.find((s) => s.key === repo).color;

    // Make alpha the top spender; beta must keep the colour it had before.
    const flipped = [...rows, row('2026-09-22', 'acme/alpha', 1, 100)];
    expect(colorOf(flipped, 'acme/beta')).toBe(colorOf(rows, 'acme/beta'));
    expect(colorOf(flipped, 'acme/alpha')).toBe(colorOf(rows, 'acme/alpha'));
  });

  it('folds repos past the palette into a single "Other" series, listed last', () => {
    const many = Array.from({ length: SERIES_COLORS.length + 3 }, (_, i) =>
      // Earlier repos spend more, so the last three are the ones that fold.
      row('2026-09-20', `acme/repo-${String(i).padStart(2, '0')}`, 1, 100 - i)
    );

    const { series, byDay } = buildSeries(many, 'repo');
    expect(series).toHaveLength(SERIES_COLORS.length + 1);
    expect(series.at(-1).key).toBe(OTHER_KEY);
    expect(series.at(-1).label).toBe('Other (3 repos)');
    expect(series.at(-1).total).toBe(92 + 91 + 90);
    expect(byDay.get('2026-09-20').get(OTHER_KEY)).toBe(92 + 91 + 90);

    const colors = series.slice(0, -1).map((s) => s.color);
    expect(new Set(colors).size).toBe(SERIES_COLORS.length);
  });

  it('labels a single folded repo in the singular', () => {
    const many = Array.from({ length: SERIES_COLORS.length + 1 }, (_, i) =>
      row('2026-09-20', `acme/repo-${String(i).padStart(2, '0')}`, 1, 100 - i)
    );
    expect(buildSeries(many, 'repo').series.at(-1).label).toBe('Other (1 repo)');
  });
});

describe('buildSeries by config', () => {
  it('builds one series per configuration with labels', () => {
    const { series, byDay } = buildSeries(rows, 'config');
    expect(series.map((s) => [s.key, s.label, s.total])).toEqual([
      ['1', 'Claude prod', 13],
      ['2', 'Cursor prod', 1],
    ]);
    expect([...byDay.get('2026-09-20')]).toEqual([
      ['1', 11],
      ['2', 1],
    ]);
  });

  it('labels usage without a configuration id', () => {
    const unconfigured = [
      { day: '2026-09-20', repo_full_name: 'acme/alpha', agent_sdk: 'claude', total_tokens: 5 },
    ];
    expect(usageConfigLabel(unconfigured[0])).toBe('Claude (no config)');
    const { series } = buildSeries(unconfigured, 'config');
    expect(series[0].key).toBe(UNKNOWN_CONFIG_KEY);
  });
});

describe('recentDays', () => {
  it('returns 30 unique UTC days, oldest first, ending today', () => {
    const days = recentDays();
    expect(days).toHaveLength(30);
    expect(new Set(days).size).toBe(30);
    expect([...days].sort()).toEqual(days);
    expect(days.at(-1)).toBe(new Date().toISOString().slice(0, 10));
  });

  it('can return a shorter window', () => {
    expect(recentDays(7)).toHaveLength(7);
  });
});

describe('buildSeries by model', () => {
  it('stacks one series per model', () => {
    const mixed = [
      { ...row('2026-09-20', 'acme/alpha', 1, 5), model: 'opus' },
      { ...row('2026-09-20', 'acme/alpha', 1, 3), model: 'haiku' },
      { ...row('2026-09-21', 'acme/alpha', 1, 2), model: 'opus' },
    ];
    const { series, byDay } = buildSeries(mixed, 'model');
    expect(series.map((s) => [s.key, s.label, s.total])).toEqual([
      ['opus', 'opus', 7],
      ['haiku', 'haiku', 3],
    ]);
    expect([...byDay.get('2026-09-20')]).toEqual([
      ['opus', 5],
      ['haiku', 3],
    ]);
  });
});

describe('buildSeries by cost metric', () => {
  it('sums cost_usd instead of tokens', () => {
    const priced = [
      { ...row('2026-09-20', 'acme/alpha', 1, 100), cost_usd: 0.5 },
      { ...row('2026-09-20', 'acme/beta', 1, 200), cost_usd: 1.2 },
    ];
    const { series } = buildSeries(priced, 'repo', 'cost');
    expect(series.map((s) => [s.key, s.total])).toEqual([
      ['acme/beta', 1.2],
      ['acme/alpha', 0.5],
    ]);
  });
});

describe('buildSeries by agent_type', () => {
  it('stacks builder vs reviewer', () => {
    const mixed = [
      row('2026-09-20', 'acme/alpha', 1, 5),
      { ...row('2026-09-20', 'acme/alpha', 1, 3), agent_type: 'reviewer' },
    ];
    const { series, byDay } = buildSeries(mixed, 'agent_type');
    expect(series.map((s) => [s.key, s.label, s.total])).toEqual([
      ['builder', 'Builder', 5],
      ['reviewer', 'Reviewer', 3],
    ]);
    expect([...byDay.get('2026-09-20')]).toEqual([
      ['builder', 5],
      ['reviewer', 3],
    ]);
  });

  it('labels subagent series', () => {
    const mixed = [
      row('2026-09-20', 'acme/alpha', 1, 5),
      { ...row('2026-09-20', 'acme/alpha', 1, 2), agent_type: 'subagent' },
    ];
    const { series } = buildSeries(mixed, 'agent_type');
    expect(series.map((s) => [s.key, s.label, s.total])).toEqual([
      ['builder', 'Builder', 5],
      ['subagent', 'Subagent', 2],
    ]);
  });
});

describe('buildSeries by user', () => {
  it('stacks one series per user', () => {
    const mixed = [
      { ...row('2026-09-20', 'acme/alpha', 1, 5), user_id: 1, username: 'alice' },
      { ...row('2026-09-20', 'acme/beta', 1, 3), user_id: 2, username: 'bob' },
      { ...row('2026-09-21', 'acme/alpha', 1, 2), user_id: 1, username: 'alice' },
    ];
    const { series, byDay } = buildSeries(mixed, 'user');
    expect(series.map((s) => [s.key, s.label, s.total])).toEqual([
      ['1', 'alice', 7],
      ['2', 'bob', 3],
    ]);
    expect([...byDay.get('2026-09-20')]).toEqual([
      ['1', 5],
      ['2', 3],
    ]);
  });
});

describe('availableUsageDimensions', () => {
  it('includes model breakdown when only one model appears in the data', () => {
    const options = availableUsageDimensions([
      { ...row('2026-09-20', 'acme/alpha', 1, 10), model: 'claude-opus' },
      { ...row('2026-09-21', 'acme/alpha', 1, 5), model: 'claude-opus' },
    ]);
    expect(options.some((d) => d.key === 'model')).toBe(true);
  });

  it('omits model when there is no usage data', () => {
    expect(availableUsageDimensions([]).some((d) => d.key === 'model')).toBe(false);
  });
});

describe('aggregateUsage', () => {
  it('collapses days into one row per repository by default', () => {
    const aggregated = aggregateUsage([
      row('2026-09-20', 'acme/alpha', 1, 3),
      row('2026-09-21', 'acme/alpha', 1, 2),
      { ...row('2026-09-21', 'acme/alpha', 1, 4), agent_type: 'reviewer' },
    ]);
    expect(aggregated.map((r) => [r.repo_full_name, r.total_tokens])).toEqual([['acme/alpha', 9]]);
  });

  it('groups by user when dimension is user', () => {
    const aggregated = aggregateUsage(
      [
        { ...row('2026-09-20', 'acme/alpha', 1, 3), user_id: 1, username: 'alice' },
        { ...row('2026-09-21', 'acme/beta', 1, 2), user_id: 1, username: 'alice' },
        { ...row('2026-09-21', 'acme/alpha', 1, 4), user_id: 2, username: 'bob' },
      ],
      { dimension: 'user' }
    );
    expect(aggregated.map((r) => [r.username, r.total_tokens])).toEqual([
      ['alice', 5],
      ['bob', 4],
    ]);
  });

  it('groups by agent type including subagent', () => {
    const aggregated = aggregateUsage(
      [
        row('2026-09-20', 'acme/alpha', 1, 3),
        { ...row('2026-09-21', 'acme/alpha', 1, 2), agent_type: 'subagent' },
        { ...row('2026-09-21', 'acme/alpha', 1, 4), agent_type: 'reviewer' },
      ],
      { dimension: 'agent_type' }
    );
    expect(aggregated.map((r) => [r.agent_type, r.total_tokens])).toEqual([
      ['reviewer', 4],
      ['builder', 3],
      ['subagent', 2],
    ]);
  });

  it('can split across models', () => {
    const aggregated = aggregateUsage(
      [
        { ...row('2026-09-20', 'acme/alpha', 1, 3), model: 'opus' },
        { ...row('2026-09-21', 'acme/alpha', 1, 2), model: 'opus' },
        { ...row('2026-09-21', 'acme/alpha', 1, 4), model: 'haiku' },
      ],
      { dimension: 'model' }
    );
    expect(aggregated.map((r) => [r.model, r.total_tokens])).toEqual([
      ['opus', 5],
      ['haiku', 4],
    ]);
  });

  it('sums cache writes with the other token types', () => {
    const aggregated = aggregateUsage([
      {
        ...row('2026-09-20', 'acme/alpha', 1, 10),
        input_tokens: 6,
        output_tokens: 4,
        cache_read_tokens: 20,
        cache_write_tokens: 3,
      },
      {
        ...row('2026-09-21', 'acme/alpha', 1, 5),
        input_tokens: 2,
        output_tokens: 3,
        cache_read_tokens: 8,
        cache_write_tokens: 1,
      },
    ]);
    expect(aggregated[0]).toMatchObject({
      input_tokens: 8,
      output_tokens: 7,
      cache_read_tokens: 28,
      cache_write_tokens: 4,
      total_tokens: 15,
    });
  });
});

describe('sumUsageMetrics', () => {
  it('includes cache write tokens in the page totals', () => {
    expect(
      sumUsageMetrics([
        { total_tokens: 10, cache_write_tokens: 2 },
        { total_tokens: 5, cache_write_tokens: 7 },
      ])
    ).toMatchObject({ total_tokens: 15, cache_write_tokens: 9 });
  });
});

describe('listSessionCostLines', () => {
  it('keeps session and review rows separate per model', () => {
    const rows = listSessionCostLines([
      { model: 'claude-opus-5', cost_usd: 0.1, agent_type: 'builder' },
      { model: 'composer-1', cost_usd: 0.02, agent_type: 'reviewer' },
      { model: 'composer-1', cost_usd: 0, agent_type: 'builder' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.agent_type).sort()).toEqual(['builder', 'reviewer']);
  });
});

describe('summarizeCostByModel', () => {
  it('sums cost per model and drops zero-cost rows', () => {
    const rows = summarizeCostByModel([
      { model: 'claude-opus-5', cost_usd: 0.1, kind: 'session' },
      { model: 'claude-opus-5', cost_usd: 0.05, kind: 'review' },
      { model: 'composer-1', cost_usd: 0, kind: 'session' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].model).toBe('claude-opus-5');
    expect(rows[0].cost_usd).toBeCloseTo(0.15, 6);
  });
});

describe('usageModelLabel', () => {
  it('falls back when a row has no model', () => {
    expect(usageModelLabel('')).toBe('Unknown');
    expect(usageModelLabel('claude-opus-4')).toBe('claude-opus-4');
  });
});

describe('formatUsd', () => {
  it('keeps small Claude costs readable', () => {
    expect(formatUsd(0)).toBe('$0');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(1.5)).toBe('$1.50');
  });
});

describe('formatAgentUsageCostLabel', () => {
  it('wraps agent cost in parentheses', () => {
    expect(formatAgentUsageCostLabel({ agentCost: 0.1 })).toBe('($0.10)');
    expect(formatAgentUsageCostLabel({ agentCost: 0.02 })).toBe('($0.02)');
  });

  it('returns null when agent cost is zero', () => {
    expect(formatAgentUsageCostLabel({ agentCost: 0 })).toBe(null);
  });
});

describe('usageRepoLabel', () => {
  it('labels empty repo names as Global', () => {
    expect(usageRepoLabel('')).toBe('Global');
    expect(usageRepoLabel('acme/alpha')).toBe('alpha');
  });
});
