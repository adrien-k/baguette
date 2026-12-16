import { useCallback, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { systemService } from '../feathers.js';
import { liveMetricsKeys } from '../queries/keys.js';
import { useAgentActivityRefresh } from './useAgentActivityRefresh.js';

/**
 * @param {{ intervalMs?: number | null, onError?: (err: unknown) => void }} options
 */
export function useLiveMetrics({ intervalMs = null, onError } = {}) {
  const query = useQuery({
    queryKey: liveMetricsKeys.all,
    retry: false,
    refetchInterval: intervalMs || false,
    queryFn: () => systemService.systemInformation(),
  });

  useEffect(() => {
    if (!query.error) return;
    onError?.(query.error);
  }, [onError, query.error, query.errorUpdatedAt]);

  const { refetch } = query;
  const reload = useCallback(() => {
    void refetch();
  }, [refetch]);
  useAgentActivityRefresh(reload);

  return { info: query.data ?? null, loading: query.isPending, reload };
}
