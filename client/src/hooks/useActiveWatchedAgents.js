import { useQuery } from '@tanstack/react-query';
import { agentsService } from '../feathers.js';
import { agentWatchKeys } from '../queries/keys.js';

const EMPTY_WATCHES = [];

/**
 * Agents the given agent is watching that are still in a turn (`running` or
 * `approval`). Watch-row and agent-status SSE events invalidate this entry
 * from `sseCacheBridge`.
 */
export function useActiveWatchedAgents(observerAgentId, { enabled = true } = {}) {
  const active = enabled && observerAgentId != null;

  const query = useQuery({
    queryKey: agentWatchKeys.observer(observerAgentId),
    queryFn: async () => {
      const result = await agentsService.listActiveWatches({
        observer_agent_id: Number(observerAgentId),
      });
      return Array.isArray(result?.watches) ? result.watches : EMPTY_WATCHES;
    },
    enabled: active,
  });

  return {
    watches: active ? (query.data ?? EMPTY_WATCHES) : EMPTY_WATCHES,
    loading: active && query.isPending,
  };
}
