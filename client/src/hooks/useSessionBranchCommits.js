import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { toastFeathersError } from '../utils/toastError.jsx';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionKeys } from '../queries/keys.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';

/**
 * Branch commits vs session base. Fetches when `enabled` is true (Diff tab or Commits
 * panel). Re-enabling refetches; `refresh()` and turn completion are the other triggers.
 */
export function useSessionBranchCommits(session, enabled = false) {
  const queryClient = useQueryClient();
  const sessionId = session?.id;
  const skip = !sessionId || isGlobalSession(session ?? {});
  const active = enabled && !skip;

  const invalidate = useCallback(() => {
    if (sessionId == null) return;
    void queryClient.invalidateQueries({ queryKey: sessionKeys.branchCommits(sessionId) });
  }, [queryClient, sessionId]);
  useInvalidateOnSessionTurnComplete(sessionId, invalidate);

  const query = useQuery({
    queryKey: sessionKeys.branchCommits(sessionId),
    enabled: active,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        const res = await sessionsService.branchCommits(sessionId);
        return res.commits ?? [];
      } catch (err) {
        toastFeathersError('Failed to load commits', err);
        return [];
      }
    },
  });

  const refresh = invalidate;

  let commits;
  if (skip) commits = [];
  else commits = query.data;

  let loading = false;
  if (active) loading = query.isPending || query.isFetching;

  return { commits, loading, refresh };
}
