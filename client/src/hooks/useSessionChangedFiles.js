import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { toastFeathersError } from '../utils/toastError.jsx';
import { parseChangedFilesResponse } from '../utils/changedFilesResponse.js';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionKeys } from '../queries/keys.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';

const EMPTY_FILES = [];

async function loadChangedFiles(loader) {
  try {
    return await loader();
  } catch (err) {
    toastFeathersError('Failed to load changed files', err);
    return EMPTY_FILES;
  }
}

/**
 * Session-wide changed files vs base, loaded once per session while `enabled`.
 * `refresh()` is the only later session fetch. When `commitSha` is set, the list
 * is replaced by that commit's files (cached per sha until refresh).
 */
export function useSessionChangedFiles(session, commitSha = null, enabled = false) {
  const queryClient = useQueryClient();
  const sessionId = session?.id;
  const skip = !sessionId || isGlobalSession(session ?? {});
  const sessionActive = enabled && !skip && !commitSha;
  const commitActive = enabled && !skip && Boolean(commitSha);

  const sessionQuery = useQuery({
    queryKey: sessionKeys.changedFiles(sessionId),
    enabled: sessionActive,
    staleTime: 0,
    retry: false,
    queryFn: () =>
      loadChangedFiles(async () =>
        parseChangedFilesResponse(await sessionsService.changedFiles(sessionId))
      ),
  });

  const commitQuery = useQuery({
    queryKey: sessionKeys.changedFiles(sessionId, commitSha || '__idle__'),
    enabled: commitActive,
    staleTime: Infinity,
    retry: false,
    queryFn: () =>
      loadChangedFiles(async () =>
        parseChangedFilesResponse(
          await sessionsService.changedFiles({ id: sessionId, commit: commitSha })
        )
      ),
  });

  const refresh = useCallback(() => {
    const key = commitSha
      ? sessionKeys.changedFiles(sessionId, commitSha)
      : sessionKeys.changedFiles(sessionId);
    void queryClient.invalidateQueries({ queryKey: key });
  }, [commitSha, queryClient, sessionId]);
  useInvalidateOnSessionTurnComplete(sessionId, refresh);

  if (skip) {
    return { files: EMPTY_FILES, loading: false, refresh };
  }
  if (commitSha) {
    return { files: commitQuery.data, loading: commitQuery.data === undefined, refresh };
  }
  let loading = false;
  if (sessionActive) {
    loading = sessionQuery.isPending || sessionQuery.isFetching;
  }
  return { files: sessionQuery.data, loading, refresh };
}
