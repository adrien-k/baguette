import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { sessionKeys } from '../queries/keys.js';
import { shouldSkipSessionCommitsToPush } from '../utils/sessionPushGitStatus.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';

async function loadCommitsToPush(sessionId) {
  try {
    const res = await sessionsService.sessionGitStatus(sessionId);
    return res.commitsToPush ?? 0;
  } catch {
    return 0;
  }
}

/** Unpushed commit count for the session push badge; refreshes when a turn completes. */
export function useSessionCommitsToPush(session) {
  const queryClient = useQueryClient();
  const sessionId = session?.id;
  const skip = shouldSkipSessionCommitsToPush(session);
  const reviewStatus = session?.review_status;
  const reviewStatusRef = useRef(reviewStatus);

  const invalidate = useCallback(() => {
    if (sessionId == null) return;
    void queryClient.invalidateQueries({ queryKey: sessionKeys.commitsToPush(sessionId) });
  }, [queryClient, sessionId]);
  useInvalidateOnSessionTurnComplete(sessionId, invalidate);

  useEffect(() => {
    if (reviewStatusRef.current === reviewStatus) return;
    reviewStatusRef.current = reviewStatus;
    if (skip || sessionId == null) return;
    invalidate();
  }, [invalidate, reviewStatus, sessionId, skip]);

  // `push:complete` is an imperative git event, not a CRUD cache row.
  useEffect(() => {
    if (sessionId == null) return undefined;
    const onPushComplete = (payload) => {
      if (String(payload?.session_id) !== String(sessionId)) return;
      invalidate();
    };
    sessionsService.on('push:complete', onPushComplete);
    return () => {
      sessionsService.off('push:complete', onPushComplete);
    };
  }, [invalidate, sessionId]);

  const query = useQuery({
    queryKey: sessionKeys.commitsToPush(sessionId),
    enabled: !skip && sessionId != null,
    staleTime: Infinity,
    retry: false,
    queryFn: () => loadCommitsToPush(sessionId),
  });

  const refreshCommitsToPush = useCallback(async () => {
    if (skip || !sessionId) return;
    await queryClient.fetchQuery({
      queryKey: sessionKeys.commitsToPush(sessionId),
      queryFn: () => loadCommitsToPush(sessionId),
      staleTime: 0,
    });
  }, [queryClient, sessionId, skip]);

  const commitsToPush = skip ? 0 : (query.data ?? 0);
  return { commitsToPush, refreshCommitsToPush };
}
