import { useQuery } from '@tanstack/react-query';
import { agentsService } from '../feathers.js';
import { agentKeys } from '../queries/keys.js';
import { findAllPages } from '../utils/feathersFindAll.js';
import { toastFeathersError } from '../utils/toastError.jsx';
import { rowsForSession } from '../utils/boundScope.js';

const EMPTY_AGENTS = [];

/**
 * Every agent on a session (all pages). Created/patched/removed events update
 * `agentKeys.list` from `sseCacheBridge` — this hook does not subscribe.
 */
export function useSessionAgents(sessionId) {
  const active = Boolean(sessionId);

  const query = useQuery({
    queryKey: agentKeys.list(sessionId),
    enabled: active,
    queryFn: async () => {
      try {
        // Page through every agent. A single `$limit: 100` sorted by ref drops
        // everyone past the first hundred, so the primary builder (or a later
        // subagent) can no longer be opened.
        return await findAllPages(agentsService, { session_id: sessionId, $sort: { ref: 1 } });
      } catch (err) {
        toastFeathersError('Failed to load agents', err);
        return EMPTY_AGENTS;
      }
    },
  });

  const agents = active ? rowsForSession(query.data ?? EMPTY_AGENTS, sessionId) : EMPTY_AGENTS;
  const primaryBuilder =
    agents.find((agent) => agent.is_primary) ??
    agents.find((agent) => agent.agent_type === 'builder');
  const reviewer = agents.find((agent) => agent.agent_type === 'reviewer');

  return {
    agents,
    loading: active && query.isPending,
    reload: query.refetch,
    primaryBuilder,
    reviewer,
  };
}
