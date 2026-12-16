import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useUsagePageState } from '../hooks/useUsagePageState.js';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { usageKeys } from '../queries/keys.js';
import UsageGraph from '../components/UsageGraph.jsx';
import UsageModelLabel from '../components/UsageModelLabel.jsx';
import ActiveAgentsSection from '../components/ActiveAgentsSection.jsx';
import SearchableSelect from '../components/SearchableSelect/index.jsx';
import { usageService, usersService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import { chipOptionClassName } from '../components/LightChipDropdown.jsx';
import { useRepoContext, GLOBAL_SCOPE } from '../context/RepoContext.jsx';
import { formatRepoLabel, duplicateRepoDisplayNames } from '../utils/repoDisplayName.js';
import {
  AGENT_TYPE_LABELS,
  USAGE_DAY_OPTIONS,
  aggregateUsage,
  formatTokens,
  formatUsd,
  metricOf,
  resolveUsageDimension,
  sumUsageMetrics,
  usageDimensionHeading,
  usageGroupLabel,
  usageGroupTitle,
} from '../utils/usageSeries.js';

function reportedCostValue(loading, showCost, costUsd) {
  if (loading) return '…';
  if (showCost) return formatUsd(costUsd);
  return '—';
}

function usageTimeline({
  loading,
  data,
  days,
  dimension,
  setDimension,
  selectedDay,
  setSelectedDay,
}) {
  if (loading) return <p className="text-sm text-faint">Loading timeline…</p>;
  if (data.reduce((s, r) => s + metricOf(r), 0) === 0) {
    return <p className="text-sm text-faint">No token usage in this range.</p>;
  }
  return (
    <UsageGraph
      rows={data}
      dayCount={days}
      dimension={dimension}
      onDimensionChange={setDimension}
      selectedDay={selectedDay}
      onSelectedDayChange={setSelectedDay}
    />
  );
}

const UNKNOWN_MODEL_FILTER = '__unknown__';

const AGENT_TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'builder', label: AGENT_TYPE_LABELS.builder },
  { value: 'reviewer', label: AGENT_TYPE_LABELS.reviewer },
  { value: 'subagent', label: AGENT_TYPE_LABELS.subagent },
];

function usageFilterPayload({ days, repo, agentType, userId, model }) {
  const payload = { days: String(days) };
  if (repo) payload.repo = repo;
  if (agentType) payload.agent_type = agentType;
  if (userId) payload.user_id = String(userId);
  if (model) payload.model = model;
  return payload;
}

function FilterChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={chipOptionClassName(active)}
    >
      {children}
    </button>
  );
}

function FilterField({ label, children, className = '' }) {
  return (
    <div className={`flex flex-col gap-1 min-w-[9rem] w-[12rem] ${className}`}>
      <span className="text-xs text-faint">{label}</span>
      {children}
    </div>
  );
}

function BudgetMeter({ label, spent, limit }) {
  if (limit == null || limit <= 0) return null;
  const pct = Math.min(100, (Number(spent) / Number(limit)) * 100);
  const over = Number(spent) >= Number(limit);
  const barClass = over ? 'bg-danger' : 'bg-brand';
  return (
    <div className="rounded-xl border border-line bg-inset/50 px-4 py-3 min-w-0">
      <div className="flex items-baseline justify-between gap-3 text-xs text-faint">
        <span>{label}</span>
        <span className="tabular-nums text-fg">
          {formatUsd(spent)} / {formatUsd(limit)}
        </span>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-control overflow-hidden">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function DrilldownTable({ title, loading, empty, columns, rows, rowKey }) {
  return (
    <section className="rounded-xl border border-line bg-inset/50 overflow-hidden">
      <div className="px-4 sm:px-6 py-3 border-b border-line">
        <h2 className="text-sm font-semibold text-heading">{title}</h2>
      </div>
      {loading ? (
        <p className="px-4 sm:px-6 py-8 text-sm text-faint">Loading…</p>
      ) : (
        <DrilldownBody empty={empty} columns={columns} rows={rows} rowKey={rowKey} />
      )}
    </section>
  );
}

function DrilldownBody({ empty, columns, rows, rowKey }) {
  if (!rows.length) {
    return <p className="px-4 sm:px-6 py-8 text-sm text-faint">{empty}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-faint border-b border-line">
            {columns.map((column) => (
              <th
                key={column.key}
                className={`font-medium px-4 sm:px-6 py-2 ${column.align === 'right' ? 'text-right' : ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-b border-line/80 last:border-0">
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`px-4 sm:px-6 py-2.5 text-fg-muted ${column.align === 'right' ? 'text-right tabular-nums' : 'text-heading'}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatCard({ label, value, hint }) {
  return (
    <div className="rounded-xl border border-line bg-inset/50 px-4 py-3 min-w-0">
      <div className="text-xs text-faint">{label}</div>
      <div className="text-lg font-semibold text-fg tabular-nums mt-0.5 truncate">{value}</div>
      {hint ? <div className="text-xs text-faint mt-0.5 truncate">{hint}</div> : null}
    </div>
  );
}

function usageDetailTable({ loading, tableRows, activeDimension, showCost, totals }) {
  if (loading) {
    return <p className="px-4 sm:px-6 py-8 text-sm text-faint">Loading details…</p>;
  }
  if (tableRows.length === 0) {
    return (
      <p className="px-4 sm:px-6 py-8 text-sm text-faint">Nothing to list for these filters.</p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-faint border-b border-line">
            <th className="font-medium px-4 sm:px-6 py-2">
              {usageDimensionHeading(activeDimension).replace(/^By /, '')}
            </th>
            <th className="font-medium px-3 py-2 w-full min-w-32">Tokens</th>
            <th className="font-medium px-3 py-2 text-right whitespace-nowrap">In</th>
            <th className="font-medium px-3 py-2 text-right whitespace-nowrap">Out</th>
            <th className="font-medium px-3 py-2 text-right whitespace-nowrap">Cache read</th>
            <th className="font-medium px-3 py-2 text-right whitespace-nowrap">Cache write</th>
            {showCost && <th className="font-medium px-4 sm:px-6 py-2 text-right">Cost</th>}
          </tr>
        </thead>
        <tbody>
          {tableRows.map((row) => {
            const share = totals.total_tokens ? (row.total_tokens / totals.total_tokens) * 100 : 0;
            return (
              <tr key={row.group_key} className="border-b border-line/80 last:border-0">
                <td className="px-4 sm:px-6 py-2.5 text-heading">
                  {activeDimension === 'model' ? (
                    <UsageModelLabel model={row.model} className="block truncate max-w-[18rem]" />
                  ) : (
                    <span title={usageGroupTitle(row, activeDimension)}>
                      {usageGroupLabel(row, activeDimension)}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="text-heading tabular-nums w-12 shrink-0">
                      {formatTokens(row.total_tokens)}
                    </span>
                    <div className="flex-1 h-1.5 rounded-full bg-control overflow-hidden min-w-16">
                      <div
                        className="h-full rounded-full bg-brand"
                        style={{ width: `${Math.max(share, share > 0 ? 2 : 0)}%` }}
                      />
                    </div>
                    <span className="text-xs text-faint tabular-nums w-10 text-right shrink-0">
                      {Math.round(share)}%
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right text-fg-muted tabular-nums whitespace-nowrap">
                  {formatTokens(row.input_tokens)}
                </td>
                <td className="px-3 py-2.5 text-right text-fg-muted tabular-nums whitespace-nowrap">
                  {formatTokens(row.output_tokens)}
                </td>
                <td className="px-3 py-2.5 text-right text-fg-muted tabular-nums whitespace-nowrap">
                  {formatTokens(row.cache_read_tokens)}
                </td>
                <td className="px-3 py-2.5 text-right text-fg-muted tabular-nums whitespace-nowrap">
                  {formatTokens(row.cache_write_tokens)}
                </td>
                {showCost && (
                  <td className="px-4 sm:px-6 py-2.5 text-right text-fg-muted tabular-nums">
                    {row.cost_usd > 0 ? formatUsd(row.cost_usd) : '—'}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function Usage() {
  const [searchParams] = useSearchParams();
  const { repos } = useRepoContext();
  const {
    days,
    repo,
    model,
    userId,
    agentType,
    dimension,
    setDimension,
    setFilter: applyFilter,
  } = useUsagePageState();

  const [rows, setRows] = useState(null);
  const [selectedUserLabel, setSelectedUserLabel] = useState(null);
  const [selectedDay, setSelectedDay] = useState(null);

  const setFilter = (patch) => {
    applyFilter(patch);
    setSelectedDay(null);
  };

  const getUsageUserOptions = useCallback(
    async (query) => {
      try {
        const found = await usageService.usageUsers({
          days: String(days),
          q: query,
        });
        return Array.isArray(found) ? found : [];
      } catch (err) {
        toastError('Failed to load users', err);
        return [];
      }
    },
    [days]
  );

  const getUsageModelOptions = useCallback(
    async (query) => {
      try {
        const found = await usageService.usageModels({
          days: String(days),
          q: query,
          ...(userId ? { user_id: String(userId) } : {}),
        });
        const list = Array.isArray(found) ? found : [];
        return list.map((m) => ({
          model: m.model ? m.model : UNKNOWN_MODEL_FILTER,
          label: m.model || 'Unknown',
        }));
      } catch (err) {
        toastError('Failed to load models', err);
        return [];
      }
    },
    [days, userId]
  );

  useEffect(() => {
    if (!userId) {
      setSelectedUserLabel(null);
      return;
    }
    usersService
      .get(userId)
      .then((u) => setSelectedUserLabel(u?.username || `User ${userId}`))
      .catch(() => setSelectedUserLabel(`User ${userId}`));
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    usageService
      .breakdown(usageFilterPayload({ days, repo, agentType, userId, model }))
      .then((d) => !cancelled && setRows(Array.isArray(d) ? d : []))
      .catch((err) => {
        if (!cancelled) {
          setRows([]);
          toastError('Failed to load usage breakdown', err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [days, repo, agentType, userId, model]);

  const filterPayload = useMemo(
    () => usageFilterPayload({ days, repo, agentType, userId, model }),
    [days, repo, agentType, userId, model]
  );
  const budgetQuery = useQuery({
    queryKey: usageKeys.budgetStatus({ user_id: userId || null }),
    queryFn: () => usageService.budgetStatus(userId ? { user_id: Number(userId) } : {}),
  });
  const topSessionsQuery = useQuery({
    queryKey: usageKeys.topSessions(filterPayload),
    queryFn: () => usageService.topSessions(filterPayload),
  });
  const byLoopQuery = useQuery({
    queryKey: usageKeys.byLoop(filterPayload),
    queryFn: () => usageService.byLoop(filterPayload),
  });

  const data = useMemo(() => rows ?? [], [rows]);
  const activeDimension = useMemo(
    () =>
      resolveUsageDimension(
        selectedDay ? data.filter((r) => r.day === selectedDay) : data,
        dimension
      ),
    [data, selectedDay, dimension]
  );
  const tableRows = useMemo(() => {
    const scoped = selectedDay ? data.filter((r) => r.day === selectedDay) : data;
    return aggregateUsage(scoped, { dimension: activeDimension });
  }, [data, selectedDay, activeDimension]);
  const totals = useMemo(() => {
    const scoped = selectedDay ? data.filter((r) => r.day === selectedDay) : data;
    return sumUsageMetrics(scoped);
  }, [data, selectedDay]);
  const showCost = data.some((r) => Number(r.cost_usd) > 0);
  const loading = rows === null;

  const duplicateNames = useMemo(
    () => duplicateRepoDisplayNames(repos.map((r) => r.full_name)),
    [repos]
  );
  const repoOptions = useMemo(
    () => [
      { value: '', label: 'All repos' },
      { value: GLOBAL_SCOPE, label: 'Global' },
      ...repos.map((r) => ({
        value: r.full_name,
        label: formatRepoLabel(r.full_name, duplicateNames),
      })),
    ],
    [repos, duplicateNames]
  );

  if (searchParams.get('tab') === 'pricing') {
    return <Navigate to="/model-pricing" replace />;
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-fg">Usage</h1>
          <p className="text-sm text-fg-muted mt-1 max-w-2xl">
            System-wide token activity. Filter by user, model, repository, or agent type; click a
            day on the timeline to zoom the table. Costs use the{' '}
            <Link to="/model-pricing" className="text-accent hover:underline">
              model pricing table
            </Link>
            .
          </p>
        </div>
      </div>

      <ActiveAgentsSection userId={userId || null} showUser={!userId} />

      {(budgetQuery.data?.user_daily_limit_usd != null ||
        budgetQuery.data?.user_monthly_limit_usd != null) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <BudgetMeter
            label="Daily budget"
            spent={budgetQuery.data?.user_daily_spent_usd}
            limit={budgetQuery.data?.user_daily_limit_usd}
          />
          <BudgetMeter
            label="Monthly budget"
            spent={budgetQuery.data?.user_monthly_spent_usd}
            limit={budgetQuery.data?.user_monthly_limit_usd}
          />
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <FilterField label="User">
          <SearchableSelect
            value={userId}
            onChange={(id) => setFilter({ user_id: id })}
            getOptions={getUsageUserOptions}
            asyncRefetchKey={days}
            placeholder="All users"
            emptyText="No users with usage"
            getOptionValue={(u) => String(u.user_id)}
            getOptionLabel={(u) => u.username || `User ${u.user_id}`}
            renderSelected={() => selectedUserLabel ?? (userId ? `User ${userId}` : '')}
          />
        </FilterField>
        <FilterField label="Model">
          <SearchableSelect
            value={model}
            onChange={(id) => setFilter({ model: id })}
            getOptions={getUsageModelOptions}
            asyncRefetchKey={`${days}:${userId}`}
            placeholder="All models"
            emptyText="No models with usage"
            getOptionValue={(m) => m.model}
            getOptionLabel={(m) => m.label}
            renderSelected={() => (model === UNKNOWN_MODEL_FILTER ? 'Unknown' : model)}
          />
        </FilterField>
        <FilterField label="Repo">
          <SearchableSelect
            value={repo}
            onChange={(value) => setFilter({ repo: value })}
            options={repoOptions}
            placeholder="All repos"
            emptyText="No repositories"
            getOptionValue={(o) => o.value}
            getOptionLabel={(o) => o.label}
          />
        </FilterField>
        <FilterField label="Agent type">
          <SearchableSelect
            value={agentType}
            onChange={(value) => setFilter({ agent_type: value })}
            options={AGENT_TYPE_OPTIONS}
            placeholder="All types"
            getOptionValue={(o) => o.value}
            getOptionLabel={(o) => o.label}
          />
        </FilterField>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-faint">Range</span>
          <div className="flex items-center gap-1.5 h-[2.625rem]">
            {USAGE_DAY_OPTIONS.map((n) => (
              <FilterChip
                key={n}
                active={days === n}
                onClick={() => setFilter({ days: String(n) })}
              >
                {n}d
              </FilterChip>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard
          label={selectedDay ? `Tokens · ${selectedDay}` : 'Tokens'}
          value={loading ? '…' : formatTokens(totals.total_tokens)}
          hint={
            totals.total_tokens
              ? `${formatTokens(totals.input_tokens)} in · ${formatTokens(totals.output_tokens)} out`
              : undefined
          }
        />
        <StatCard
          label="Cache reads"
          value={loading ? '…' : formatTokens(totals.cache_read_tokens)}
        />
        <StatCard
          label="Active days"
          value={
            loading
              ? '…'
              : String(new Set(data.filter((r) => metricOf(r) > 0).map((r) => r.day)).size)
          }
          hint={`of ${days}`}
        />
        <StatCard
          label="Reported cost"
          value={reportedCostValue(loading, showCost, totals.cost_usd)}
          hint={showCost ? 'Estimated from model pricing table' : 'No cost in this range'}
        />
      </div>

      <section className="rounded-xl border border-line bg-inset/50 p-4 sm:p-6">
        {usageTimeline({
          loading,
          data,
          days,
          dimension,
          setDimension,
          selectedDay,
          setSelectedDay,
        })}
      </section>

      <section className="rounded-xl border border-line bg-inset/50 overflow-hidden">
        <div className="px-4 sm:px-6 py-3 border-b border-line flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-heading">
            {usageDimensionHeading(activeDimension)}
            {selectedDay ? <span className="font-normal text-faint"> · {selectedDay}</span> : null}
          </h2>
          {selectedDay && (
            <button
              type="button"
              onClick={() => setSelectedDay(null)}
              className="text-xs text-fg-muted hover:text-heading"
            >
              Show all days
            </button>
          )}
        </div>
        {usageDetailTable({ loading, tableRows, activeDimension, showCost, totals })}
      </section>

      <DrilldownTable
        title="Top sessions by cost"
        loading={topSessionsQuery.isPending}
        empty="No session spend in this range."
        rows={Array.isArray(topSessionsQuery.data) ? topSessionsQuery.data : []}
        rowKey={(row) => row.session_id}
        columns={[
          {
            key: 'session',
            header: 'Session',
            cell: (row) => (
              <Link to={`/session/${row.session_id}`} className="text-accent hover:underline">
                {row.label || `Session ${row.session_id}`}
              </Link>
            ),
          },
          {
            key: 'user',
            header: 'User',
            cell: (row) => row.username || (row.user_id != null ? `User ${row.user_id}` : '—'),
          },
          {
            key: 'cost',
            header: 'Cost',
            align: 'right',
            cell: (row) => (row.cost_usd > 0 ? formatUsd(row.cost_usd) : '—'),
          },
        ]}
      />

      <DrilldownTable
        title="Spend by loop"
        loading={byLoopQuery.isPending}
        empty="No loop spend in this range."
        rows={Array.isArray(byLoopQuery.data) ? byLoopQuery.data : []}
        rowKey={(row) => row.loop_id}
        columns={[
          {
            key: 'loop',
            header: 'Loop',
            cell: (row) => row.name || `Loop ${row.loop_id}`,
          },
          {
            key: 'period',
            header: 'Period',
            cell: (row) => row.budget_period || 'total',
          },
          {
            key: 'cost',
            header: 'Cost',
            align: 'right',
            cell: (row) => (row.cost_usd > 0 ? formatUsd(row.cost_usd) : '—'),
          },
        ]}
      />
    </div>
  );
}
