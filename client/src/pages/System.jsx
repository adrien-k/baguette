import { useState, useCallback, useEffect } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSection } from '../components/SettingsSection.jsx';
import { useSystemInfo } from '../hooks/useSystemInfo.js';
import { useAuth } from '../hooks/useAuth.jsx';
import { systemMaintenanceService } from '../feathers.js';
import { systemMaintenanceKeys } from '../queries/keys.js';
import { NEUTRAL_BUTTON_CLASS } from '../utils/buttonStyles.js';
import { LoadingState } from '../components/Spinner.jsx';
import { BANNER_DANGER } from '../utils/ui.js';
import { cpuLoadPercent, formatBytes, formatUptime } from '../utils/systemInfoMetrics.js';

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

function StorageSummaryCard({ label, bytes, sub }) {
  return (
    <div className="rounded-lg border border-line px-3 py-2">
      <div className="text-xs text-faint">{label}</div>
      <div className="text-sm text-heading mt-0.5">{formatBytes(bytes)}</div>
      {sub ? <div className="text-xs text-faint mt-0.5">{sub}</div> : null}
    </div>
  );
}

function dockerUsageSub(usage, noun) {
  if (!usage) return null;
  const count = usage.total_count ?? 0;
  const reclaimable = usage.reclaimable_bytes ?? 0;
  const countLabel = `${count} ${noun}${count === 1 ? '' : 's'}`;
  if (reclaimable > 0) {
    return `${countLabel} · ${formatBytes(reclaimable)} reclaimable`;
  }
  return countLabel;
}

function StorageHygieneSection({ isAdmin }) {
  const queryClient = useQueryClient();
  const [refreshNonce, setRefreshNonce] = useState(0);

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

  const dockerQuery = useQuery({
    queryKey: systemMaintenanceKeys.docker(refreshNonce),
    queryFn: () =>
      systemMaintenanceService.dockerStorage({
        force_refresh: refreshNonce > 0,
      }),
    enabled: isAdmin,
    staleTime: 60_000,
  });

  const homeCachesQuery = useQuery({
    queryKey: systemMaintenanceKeys.homeCaches(refreshNonce),
    queryFn: () => systemMaintenanceService.homeCaches(),
    enabled: isAdmin,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (breakdownQuery.error) {
      toastError('Failed to load storage breakdown', breakdownQuery.error);
    }
  }, [breakdownQuery.error]);

  useEffect(() => {
    if (dockerQuery.error) {
      toastError('Failed to load Docker storage', dockerQuery.error);
    }
  }, [dockerQuery.error]);

  useEffect(() => {
    if (homeCachesQuery.error) {
      toastError('Failed to load home caches', homeCachesQuery.error);
    }
  }, [homeCachesQuery.error]);

  const invalidateStorage = () =>
    queryClient.invalidateQueries({ queryKey: systemMaintenanceKeys.all });

  const pruneOrphans = useMutation({
    mutationFn: () => systemMaintenanceService.pruneOrphanWorktrees(),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to prune orphan worktrees', err),
  });

  const pruneDocker = useMutation({
    mutationFn: () => systemMaintenanceService.pruneDockerSystem(),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to prune Docker system', err),
  });

  const wipeHomeCache = useMutation({
    mutationFn: (id) => systemMaintenanceService.wipeHomeCache({ id }),
    onSuccess: () => invalidateStorage(),
    onError: (err) => toastError('Failed to wipe home cache', err),
  });

  if (!isAdmin) return null;

  const breakdown = breakdownQuery.data;
  const orphanCount = breakdown?.orphans?.length ?? 0;
  const docker = dockerQuery.data;
  const homeCaches = homeCachesQuery.data;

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
          <StorageSummaryCard label="Global sessions" bytes={breakdown.global_sessions_bytes} />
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

  let dockerBody = null;
  if (dockerQuery.isPending && !docker) {
    dockerBody = <p className="text-sm text-faint">Reading Docker disk usage…</p>;
  } else if (dockerQuery.error && !docker) {
    dockerBody = (
      <div role="alert" className={`rounded-lg px-3 py-3 text-sm ${BANNER_DANGER}`}>
        <p>Failed to load Docker storage.</p>
        <button
          type="button"
          onClick={() => dockerQuery.refetch()}
          className={`${NEUTRAL_BUTTON_CLASS} mt-3`}
        >
          Retry
        </button>
      </div>
    );
  } else if (!docker?.available) {
    dockerBody = (
      <p className="text-sm text-faint">
        Docker usage unavailable
        {docker?.error ? `: ${docker.error}` : '.'}
      </p>
    );
  } else {
    dockerBody = (
      <div className="grid grid-cols-2 gap-2">
        <StorageSummaryCard
          label="Containers"
          bytes={docker.containers?.size_bytes ?? 0}
          sub={dockerUsageSub(docker.containers, 'container')}
        />
        <StorageSummaryCard
          label="Images"
          bytes={docker.images?.size_bytes ?? 0}
          sub={dockerUsageSub(docker.images, 'image')}
        />
      </div>
    );
  }

  const wipingAll = wipeHomeCache.isPending && wipeHomeCache.variables === 'all';
  const cacheRows = homeCaches?.caches ?? [];
  let homeCachesBody = null;
  if (homeCachesQuery.isPending && !homeCaches) {
    homeCachesBody = <p className="text-sm text-faint">Scanning home caches…</p>;
  } else if (homeCachesQuery.error && !homeCaches) {
    homeCachesBody = (
      <div role="alert" className={`rounded-lg px-3 py-3 text-sm ${BANNER_DANGER}`}>
        <p>Failed to load home caches.</p>
        <button
          type="button"
          onClick={() => homeCachesQuery.refetch()}
          className={`${NEUTRAL_BUTTON_CLASS} mt-3`}
        >
          Retry
        </button>
      </div>
    );
  } else if (cacheRows.length === 0) {
    homeCachesBody = <p className="text-sm text-faint">No tool caches found in the home folder.</p>;
  } else {
    homeCachesBody = (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-faint border-b border-line">
              <th className="py-1.5 pr-3 font-medium">Cache</th>
              <th className="py-1.5 pr-3 font-medium">Size</th>
              <th className="py-1.5 font-medium"> </th>
            </tr>
          </thead>
          <tbody>
            {cacheRows.map((cache) => {
              const wipingThis = wipeHomeCache.isPending && wipeHomeCache.variables === cache.id;
              return (
                <tr key={cache.id} className="border-b border-line last:border-0">
                  <td className="py-1.5 pr-3">
                    <div className="text-heading">{cache.label}</div>
                    <div className="text-xs text-faint font-mono break-all">
                      {(cache.paths ?? []).join(', ')}
                    </div>
                  </td>
                  <td className="py-1.5 pr-3">{formatBytes(cache.size_bytes)}</td>
                  <td className="py-1.5 text-right">
                    <button
                      type="button"
                      onClick={() => wipeHomeCache.mutate(cache.id)}
                      disabled={wipeHomeCache.isPending}
                      className={NEUTRAL_BUTTON_CLASS}
                    >
                      {wipingThis ? 'Wiping…' : `Wipe ${cache.label}`}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const homeCachesSection = (
    <div className="space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <h4 className="text-sm font-semibold text-heading">Home caches</h4>
        <button
          type="button"
          onClick={() => wipeHomeCache.mutate('all')}
          disabled={wipeHomeCache.isPending || cacheRows.length === 0}
          className={NEUTRAL_BUTTON_CLASS}
        >
          {wipingAll ? 'Wiping…' : 'Wipe all caches'}
        </button>
      </div>
      <p className="text-xs text-faint">
        Package and toolchain caches in the home folder. Wiping them frees disk; tools re-download
        on next use. Auth and the data directory are not touched.
      </p>
      {homeCaches?.home ? (
        <p className="text-xs text-faint font-mono break-all">{homeCaches.home}</p>
      ) : null}
      {homeCachesBody}
    </div>
  );

  const body = (
    <div className="space-y-6">
      {breakdownBody}

      <div className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h4 className="text-sm font-semibold text-heading">Docker</h4>
          <button
            type="button"
            onClick={() => pruneDocker.mutate()}
            disabled={pruneDocker.isPending || !docker?.available}
            className={NEUTRAL_BUTTON_CLASS}
          >
            {pruneDocker.isPending ? 'Pruning…' : 'System prune'}
          </button>
        </div>
        <p className="text-xs text-faint">
          Removes stopped containers, unused networks, dangling images, and unused build cache.
        </p>
        {dockerBody}
      </div>

      {homeCachesSection}
    </div>
  );

  const storageRefreshing =
    breakdownQuery.isFetching || dockerQuery.isFetching || homeCachesQuery.isFetching;

  return (
    <div className="space-y-4 border-t border-line pt-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setRefreshNonce((n) => n + 1)}
          disabled={storageRefreshing}
          className="text-xs text-accent hover:underline disabled:text-faint"
        >
          {storageRefreshing ? 'Refreshing…' : 'Refresh storage'}
        </button>
      </div>
      {body}
    </div>
  );
}

export default function System() {
  const { user } = useAuth();
  const isAdmin = Boolean(user?.admin);
  const [showDiskDetails, setShowDiskDetails] = useState(false);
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
  const cpuPct = cpuLoadPercent(info);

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

        <SettingsSection title="Host" description="Hostname, architecture, and kernel uptime.">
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
              </div>
            )}
          />
        </SettingsSection>

        {info && loadAvg?.length && info.cpu ? (
          <SettingsSection title="CPU">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-fg-muted">Load (1 min)</span>
                <span className="text-heading">
                  {loadAvg[0].toFixed(2)} / {info.cpu.count} core
                  {info.cpu.count === 1 ? '' : 's'}
                </span>
              </div>
              <UsageMeter used={loadAvg[0]} total={info.cpu.count} />
              <p className="text-xs text-faint">
                {[
                  loadAvg.length > 1 ? `5 min ${loadAvg[1].toFixed(2)}` : null,
                  loadAvg.length > 2 ? `15 min ${loadAvg[2].toFixed(2)}` : null,
                  cpuPct != null ? `${cpuPct}% of capacity` : null,
                  info.cpu.model,
                  info.cpu.speed_mhz ? `${info.cpu.speed_mhz} MHz` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          </SettingsSection>
        ) : null}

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

        {disk || isAdmin ? (
          <SettingsSection title="Disk">
            <div className="space-y-4">
              {disk ? (
                <div className="space-y-2">
                  <p className="text-xs text-faint font-mono break-all">{disk.path}</p>
                  <div className="flex justify-between text-sm">
                    <span className="text-fg-muted">Used</span>
                    <span className="text-heading">
                      {formatBytes(disk.total_bytes - disk.available_bytes)} /{' '}
                      {formatBytes(disk.total_bytes)}
                    </span>
                  </div>
                  <UsageMeter
                    used={disk.total_bytes - disk.available_bytes}
                    total={disk.total_bytes}
                  />
                  <p className="text-xs text-faint">
                    {formatBytes(disk.available_bytes)} available on this filesystem
                  </p>
                </div>
              ) : null}
              {isAdmin ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowDiskDetails((open) => !open)}
                    className="text-xs text-accent hover:underline"
                  >
                    {showDiskDetails ? 'Hide details' : 'Show details'}
                  </button>
                </div>
              ) : null}
              {isAdmin && showDiskDetails ? <StorageHygieneSection isAdmin /> : null}
            </div>
          </SettingsSection>
        ) : null}
      </div>
    </div>
  );
}
