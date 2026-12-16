import { useCallback, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usageService } from '../feathers.js';
import { activeAgentKeys } from '../queries/keys.js';
import { useAgentActivityRefresh } from './useAgentActivityRefresh.js';

const POLL_MS = 30_000;
const EMPTY_AGENTS = [];

/**
 * @param {{ intervalMs?: number | null, userId?: number | string | null, onError?: (err: unknown) => void }} options
 */
export function useActiveAgents({ userId = null, intervalMs = POLL_MS, onError } = {}) {
  const query = useQuery({
    queryKey: activeAgentKeys.list(userId),
    retry: false,
    refetchInterval: intervalMs || false,
    queryFn: async () => {
      const data = await usageService.activeAgents(userId ? { user_id: String(userId) } : {});
      return Array.isArray(data) ? data : EMPTY_AGENTS;
    },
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

  return {
    agents: query.data ?? EMPTY_AGENTS,
    loading: query.isPending,
    reload,
  };
}
