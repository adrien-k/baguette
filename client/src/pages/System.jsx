import { useState, useCallback, useEffect } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSection } from '../components/SettingsSection.jsx';
import { useSystemInfo } from '../hooks/useSystemInfo.js';
import { useAuth } from '../hooks/useAuth.jsx';
import { systemMaintenanceService } from '../feathers.js';
import { systemMaintenanceKeys } from '../queries/keys.js';
import { NEUTRAL_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';
import TextInput from '../components/TextInput.jsx';
import { LoadingState } from '../components/Spinner.jsx';
import { BANNER_DANGER } from '../utils/ui.js';
import { formatBytes, formatUptime } from '../utils/systemInfoMetrics.js';

function UsageMeter({ used, total }) {
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  return (
    <div className="h-2 rounded-full bg-control overflow-hidden">
      <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pct}%` }} />
    </div>
  );
}

function SystemLoadError({ onRetry }) {
  return (
    <div role="alert" className={`rounded-lg px-3 py-3 text-sm ${BANNER_DANGER}`}>
      <p>Failed to load system information.</p>
      <button type="button" onClick={onRetry} className={`${NEUTRAL_BUTTON_CLASS} mt-3`}>
        Retry
      </button>
    </div>
  );
}

function SystemSectionBody({ loading, refreshing, info, onRetry, render }) {
  if ((loading || refreshing) && !info) {
    return <LoadingState size="sm" className="py-2" />;
  }
  if (!info) return <SystemLoadError onRetry={onRetry} />;
  return render(info);
}

function SystemStat({ label, value, sub }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4 py-2 border-b border-line last:border-0">
      <span className="text-sm text-fg-muted">{label}</span>
      <div className="text-sm text-heading text-left sm:text-right">
        <div>{value}</div>
        {sub ? <div className="text-xs text-faint mt-0.5">{sub}</div> : null}
      </div>
    </div>
  );
}

function parseOptionalDays(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1) return undefined;
  return n;
}

function retentionFieldValue(value) {
  if (value == null) return '';
  return String(value);
}

function StorageSummaryCard({ label, bytes }) {
  return (
    <div className="rounded-lg border border-line px-3 py-2">
      <div className="text-xs text-faint">{label}</div>
      <div className="text-sm text-heading mt-0.5">{formatBytes(bytes)}</div>
    </div>
  );
}

function StorageHygieneSection({ isAdmin }) {
  const queryClient = useQueryClient();
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [pruneDays, setPruneDays] = useState('30');
  const [eventRetention, setEventRetention] = useState('');
  const [archiveRetention, setArchiveRetention] = useState('');
  const [retentionReady, setRetentionReady] = useState(false);

  const retentionQuery = useQuery({
    queryKey: systemMaintenanceKeys.retention(),
    queryFn: () => systemMaintenanceService.retentionSettings(),
    enabled: isAdmin,
    staleTime: 60_000,
  });

  const breakdownQuery = useQuery({
    queryKey: systemMaintenanceKeys.breakdown(refreshNonce),
    queryFn: () =>
      systemMaintenanceService.storageBreakdown({
        force_refresh: refreshNonce > 0,
      }),
    enabled: isAdmin,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (breakdownQuery.error) {
      toastError('Failed to load storage breakdown', breakdownQuery.error);
    }
  }, [breakdownQuery.error]);

  useEffect(() => {
    if (retentionQuery.error) {
      toastError('Failed to load retention settings', retentionQuery.error);
    }
  }, [retentionQuery.error]);

  useEffect(() => {
    const retention = retentionQuery.data ?? breakdownQuery.data?.retention;
    if (!retention || retentionReady) return;
    setEventRetention(retentionFieldValue(retention.event_log_retention_days));
    setArchiveRetention(retentionFieldValue(retention.auto_archive_merged_days));
    setRetentionReady(true);
  }, [retentionQuery.data, breakdownQuery.data, retentionReady]);

  const invalidateStorage = () =>
    queryClient.invalidateQueries({ queryKey: systemMaintenanceKeys.all });

  const pruneOrphans = useMutation({
    mutationFn: () => systemMaintenanceService.pruneOrphanWorktrees(),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to prune orphan worktrees', err),
  });

  const pruneLogs = useMutation({
    mutationFn: (olderThanDays) =>
      systemMaintenanceService.pruneEventLogs({ older_than_days: olderThanDays }),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to prune old event logs', err),
  });

  const saveRetention = useMutation({
    mutationFn: (payload) => systemMaintenanceService.updateRetentionSettings(payload),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to save retention settings', err),
  });

  if (!isAdmin) return null;

  const breakdown = breakdownQuery.data;
  const orphanCount = breakdown?.orphans?.length ?? 0;

  const handlePruneLogs = () => {
    const days = parseOptionalDays(pruneDays);
    if (days == null) {
      toastError('Failed to prune old event logs', new Error('Enter a whole number of days >= 1'));
      return;
    }
    pruneLogs.mutate(days);
  };

  const handleSaveRetention = () => {
    const eventDays = parseOptionalDays(eventRetention);
    const archiveDays = parseOptionalDays(archiveRetention);
    if (eventDays === undefined || archiveDays === undefined) {
      toastError(
        'Failed to save retention settings',
        new Error('Retention days must be empty or a whole number >= 1')
      );
      return;
    }
    saveRetention.mutate({
      event_log_retention_days: eventDays,
      auto_archive_merged_days: archiveDays,
    });
  };

  let breakdownBody = null;
  if (breakdownQuery.isPending && !breakdown) {
    breakdownBody = <p className="text-sm text-faint">Scanning disk usage…</p>;
  } else if (!breakdown) {
    breakdownBody = (
      <div role="alert" className={`rounded-lg px-3 py-3 text-sm ${BANNER_DANGER}`}>
        <p>Failed to load storage breakdown.</p>
        <button
          type="button"
          onClick={() => breakdownQuery.refetch()}
          className={`${NEUTRAL_BUTTON_CLASS} mt-3`}
        >
          Retry
        </button>
      </div>
    );
  } else {
    breakdownBody = (
      <>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <StorageSummaryCard label="Total" bytes={breakdown.total_bytes} />
          <StorageSummaryCard label="Repositories" bytes={breakdown.repos_bytes} />
          <StorageSummaryCard label="Database" bytes={breakdown.database_bytes} />
          <StorageSummaryCard label="Images" bytes={breakdown.images_bytes} />
          <StorageSummaryCard label="Session files" bytes={breakdown.session_files_bytes} />
          <StorageSummaryCard label="Agent events" bytes={breakdown.agent_events_bytes} />
        </div>

        <div>
          <h4 className="text-sm font-semibold text-heading mb-2">Per-repo storage</h4>
          {breakdown.repos.length === 0 ? (
            <p className="text-sm text-faint">No repositories on disk.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-faint border-b border-line">
                    <th className="py-1.5 pr-3 font-medium">Repo</th>
                    <th className="py-1.5 pr-3 font-medium">Size</th>
                    <th className="py-1.5 pr-3 font-medium">Sessions</th>
                    <th className="py-1.5 font-medium">Orphans</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.repos.map((repo) => (
                    <tr key={repo.name} className="border-b border-line last:border-0">
                      <td className="py-1.5 pr-3 text-heading">{repo.name}</td>
                      <td className="py-1.5 pr-3">{formatBytes(repo.total_bytes)}</td>
                      <td className="py-1.5 pr-3">{repo.session_count}</td>
                      <td className="py-1.5">{repo.orphan_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <h4 className="text-sm font-semibold text-heading">Orphan worktrees ({orphanCount})</h4>
            <button
              type="button"
              onClick={() => pruneOrphans.mutate()}
              disabled={pruneOrphans.isPending || orphanCount === 0}
              className={NEUTRAL_BUTTON_CLASS}
            >
              {pruneOrphans.isPending ? 'Pruning…' : 'Prune orphan worktrees'}
            </button>
          </div>
          {orphanCount === 0 ? (
            <p className="text-sm text-faint">No orphan worktrees.</p>
          ) : (
            <ul className="text-sm space-y-1">
              {breakdown.orphans.map((orphan) => (
                <li key={orphan.path} className="font-mono text-xs break-all text-fg-muted">
                  {orphan.repo_name}/{orphan.session_dir} · {formatBytes(orphan.size_bytes)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </>
    );
  }

  const body = (
    <div className="space-y-6">
      {breakdownBody}

      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-heading">Event logs</h4>
        <label className="block text-sm text-fg-muted" htmlFor="event-log-prune-days">
          Delete event logs older than (days)
        </label>
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
          <TextInput
            id="event-log-prune-days"
            type="number"
            min="1"
            value={pruneDays}
            onChange={(event) => setPruneDays(event.target.value)}
            className="sm:max-w-[10rem]"
          />
          <button
            type="button"
            onClick={handlePruneLogs}
            disabled={pruneLogs.isPending}
            className={NEUTRAL_BUTTON_CLASS}
          >
            {pruneLogs.isPending ? 'Pruning…' : 'Prune old event logs'}
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-heading">Retention policy</h4>
        <p className="text-xs text-faint">
          Leave a field empty to disable that automatic cleanup. Housekeeping runs daily.
        </p>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm text-fg-muted mb-1" htmlFor="event-log-retention-days">
              Event log retention (days)
            </label>
            <TextInput
              id="event-log-retention-days"
              type="number"
              min="1"
              value={eventRetention}
              onChange={(event) => setEventRetention(event.target.value)}
              placeholder="disabled"
            />
          </div>
          <div>
            <label className="block text-sm text-fg-muted mb-1" htmlFor="auto-archive-merged-days">
              Auto-archive merged sessions (days)
            </label>
            <TextInput
              id="auto-archive-merged-days"
              type="number"
              min="1"
              value={archiveRetention}
              onChange={(event) => setArchiveRetention(event.target.value)}
              placeholder="disabled"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={handleSaveRetention}
          disabled={saveRetention.isPending}
          className={PRIMARY_BUTTON_SIZED}
        >
          {saveRetention.isPending ? 'Saving…' : 'Save retention settings'}
        </button>
      </div>
    </div>
  );

  return (
    <SettingsSection
      title="Storage & Hygiene"
      description="Per-repo disk usage, orphan worktrees, event-log cleanup, and retention."
      headerAside={
        <button
          type="button"
          onClick={() => setRefreshNonce((n) => n + 1)}
          disabled={breakdownQuery.isFetching}
          className="text-xs text-accent hover:underline disabled:text-faint"
        >
          {breakdownQuery.isFetching ? 'Refreshing…' : 'Refresh storage'}
        </button>
      }
    >
      {body}
    </SettingsSection>
  );
}

export default function System() {
  const { user } = useAuth();
  const isAdmin = Boolean(user?.admin);
  const [refreshing, setRefreshing] = useState(false);
  const onLoadError = useCallback(
    (err) => toastError('Failed to load system information', err),
    []
  );
  const { info, loading, reload } = useSystemInfo({ onError: onLoadError });

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  };

  const mem = info?.memory;
  const disk = info?.disk;
  const loadAvg = info?.load_avg;

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-fg">System</h1>
        <p className="text-sm text-fg-muted mt-1 max-w-2xl">
          Host resources and deployment info for this Baguette instance. Disk usage is for the data
          directory.
        </p>
      </div>

      <div className="space-y-6">
        <SettingsSection
          title="Deployment"
          description="Version baked into the container image at build time."
        >
          <div className="flex justify-end -mt-2 mb-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading || refreshing}
              className="text-xs text-accent hover:underline disabled:text-faint"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
          <SystemSectionBody
            loading={loading}
            refreshing={refreshing}
            info={info}
            onRetry={handleRefresh}
            render={(loaded) => (
              <div>
                <SystemStat
                  label="Git revision"
                  value={loaded.git_sha ? loaded.git_sha.slice(0, 12) : '—'}
                  sub={loaded.git_sha && loaded.git_sha.length > 12 ? loaded.git_sha : null}
                />
                <SystemStat
                  label="Container uptime"
                  value={
                    loaded.container_uptime_seconds != null
                      ? formatUptime(loaded.container_uptime_seconds)
                      : '—'
                  }
                  sub={
                    loaded.container_uptime_seconds == null
                      ? 'Not running in Docker (or unavailable)'
                      : null
                  }
                />
              </div>
            )}
          />
        </SettingsSection>

        <SettingsSection title="Host" description="Kernel uptime and CPU load averages.">
          <SystemSectionBody
            loading={loading}
            refreshing={refreshing}
            info={info}
            onRetry={handleRefresh}
            render={(loaded) => (
              <div>
                <SystemStat
                  label="Hostname"
                  value={loaded.hostname}
                  sub={`${loaded.platform} · ${loaded.arch}`}
                />
                <SystemStat label="Host uptime" value={formatUptime(loaded.uptime_seconds)} />
                <SystemStat
                  label="CPU"
                  value={`${loaded.cpu.count} core${loaded.cpu.count === 1 ? '' : 's'}`}
                  sub={[
                    loaded.cpu.model,
                    loaded.cpu.speed_mhz ? `${loaded.cpu.speed_mhz} MHz` : null,
                    loadAvg?.length ? `Load ${loadAvg.map((n) => n.toFixed(2)).join(' / ')}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              </div>
            )}
          />
        </SettingsSection>

        {info && mem ? (
          <SettingsSection title="Memory">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-fg-muted">Used</span>
                <span className="text-heading">
                  {formatBytes(mem.used_bytes)} / {formatBytes(mem.total_bytes)}
                </span>
              </div>
              <UsageMeter used={mem.used_bytes} total={mem.total_bytes} />
              <p className="text-xs text-faint">
                {formatBytes(mem.free_bytes)} free for the OS and other processes
              </p>
            </div>
          </SettingsSection>
        ) : null}

        <StorageHygieneSection isAdmin={isAdmin} />

        {info && disk ? (
          <SettingsSection title="Disk">
            <div className="space-y-2">
              <p className="text-xs text-faint font-mono break-all">{disk.path}</p>
              <div className="flex justify-between text-sm">
                <span className="text-fg-muted">Used</span>
                <span className="text-heading">
                  {formatBytes(disk.total_bytes - disk.available_bytes)} /{' '}
                  {formatBytes(disk.total_bytes)}
                </span>
              </div>
              <UsageMeter used={disk.total_bytes - disk.available_bytes} total={disk.total_bytes} />
              <p className="text-xs text-faint">
                {formatBytes(disk.available_bytes)} available on this filesystem
              </p>
            </div>
          </SettingsSection>
        ) : null}
      </div>
    </div>
  );
}
