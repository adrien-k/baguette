import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionKeys } from '../queries/keys.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';
import { useMarkSessionDiffStaleOnFileTools } from './useMarkSessionDiffStaleOnFileTools.js';
import { scopeKeyOf } from '../utils/boundScope.js';

/** @typedef {null | 'viewing' | 'background'} DiffStaleMode */

function diffErrorMessage(error) {
  if (!error) return null;
  if (error.message) return error.message;
  return 'Failed to load diff';
}

/**
 * Branch or single-commit diff text. Loads when the Diff tab is first opened (or commit
 * changes). While the Diff tab is open and the cache becomes `stale`, keeps showing the
 * cached diff until `refresh()`. Leaving the tab or opening it with a stale cache refetches.
 */
export function useSessionDiff(
  session,
  selectedCommit = 'all',
  enabled = true,
  selectedFile = null
) {
  const sessionId = session?.id;
  const skip = !sessionId || isGlobalSession(session ?? {});
  const commitKey = selectedCommit || 'all';
  const fileKey = selectedFile ?? '';
  const scopeKey = skip ? '' : scopeKeyOf(sessionId, commitKey);

  const [staleMode, setStaleMode] = useState(/** @type {DiffStaleMode} */ (null));
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [heldNonce, setHeldNonce] = useState(0);
  const [scopeEpoch, setScopeEpoch] = useState(scopeKey);
  const [fileHints, setFileHints] = useState({
    scopeKey,
    fileByFile: false,
    diffFile: /** @type {string | null} */ (null),
  });
  const appliedUpdateRef = useRef(0);

  if (scopeEpoch !== scopeKey) {
    setScopeEpoch(scopeKey);
    setStaleMode(null);
    setRefreshNonce(0);
    setHeldNonce(0);
    setFileHints({ scopeKey, fileByFile: false, diffFile: null });
  }

  const hintsForScope =
    fileHints.scopeKey === scopeKey ? fileHints : { scopeKey, fileByFile: false, diffFile: null };

  const syncStaleMode = useCallback((/** @type {DiffStaleMode} */ mode) => {
    setStaleMode(mode);
  }, []);

  const markStale = useCallback(() => {
    setHeldNonce(refreshNonce);
    const mode = enabled ? 'viewing' : 'background';
    syncStaleMode(mode);
  }, [enabled, refreshNonce, syncStaleMode]);

  useMarkSessionDiffStaleOnFileTools(sessionId, markStale);
  useInvalidateOnSessionTurnComplete(sessionId, markStale);

  useEffect(() => {
    if (!enabled && staleMode === 'viewing') syncStaleMode('background');
  }, [enabled, staleMode, syncStaleMode]);

  useEffect(() => {
    appliedUpdateRef.current = 0;
  }, [scopeKey]);

  const holdViewingStale = staleMode === 'viewing' && refreshNonce === heldNonce;
  const fetchEnabled = !skip && enabled && !holdViewingStale;

  const query = useQuery({
    queryKey: sessionKeys.diff(sessionId, commitKey, fileKey, refreshNonce),
    enabled: fetchEnabled,
    staleTime: Infinity,
    retry: false,
    placeholderData: (previousData, previousQuery) => {
      if (!previousData) return undefined;
      const previousKey = previousQuery?.queryKey;
      if (!Array.isArray(previousKey)) return undefined;
      if (previousKey[2] !== sessionKeys.diff(sessionId)[2]) return undefined;
      if (previousKey[3] !== commitKey) return undefined;
      return previousData;
    },
    queryFn: async () => {
      const payload = { id: sessionId };
      if (commitKey !== 'all') payload.commit = commitKey;
      const effectiveFile =
        selectedFile ?? (hintsForScope.fileByFile ? hintsForScope.diffFile : null);
      if (hintsForScope.fileByFile && effectiveFile) {
        payload.file_path = effectiveFile;
        payload.file_by_file = true;
      }
      const res = await sessionsService.diff(payload);
      return {
        diff: res.diff || '',
        fileByFile: !!res.file_by_file,
        diffFile: res.file_path || null,
      };
    },
  });

  useEffect(() => {
    if (skip || !enabled || staleMode !== 'background') return;
    setRefreshNonce((nonce) => (nonce === 0 ? 1 : nonce + 1));
  }, [skip, enabled, staleMode, scopeKey]);

  useEffect(() => {
    if (!query.isSuccess || query.isPlaceholderData || !query.data) return;
    const nextHints = {
      scopeKey,
      fileByFile: query.data.fileByFile,
      diffFile: query.data.diffFile,
    };
    setFileHints((prev) => {
      if (
        prev.scopeKey === nextHints.scopeKey &&
        prev.fileByFile === nextHints.fileByFile &&
        prev.diffFile === nextHints.diffFile
      ) {
        return prev;
      }
      return nextHints;
    });
    if (query.dataUpdatedAt === appliedUpdateRef.current) return;
    appliedUpdateRef.current = query.dataUpdatedAt;
    if (staleMode) syncStaleMode(null);
  }, [
    query.isSuccess,
    query.isPlaceholderData,
    query.data,
    query.dataUpdatedAt,
    scopeKey,
    staleMode,
    syncStaleMode,
  ]);

  const refresh = useCallback(() => {
    setRefreshNonce((nonce) => (nonce === 0 ? 1 : nonce + 1));
  }, []);

  const payload = query.data;
  let loading = false;
  if (!skip && enabled) {
    loading = query.isFetching || (payload == null && query.isPending);
  }

  return {
    diff: payload?.diff ?? null,
    fileByFile: payload?.fileByFile ?? false,
    diffFile: payload?.diffFile ?? null,
    loading,
    error: diffErrorMessage(query.error),
    stale: payload != null && staleMode !== null,
    hasFetched: payload != null,
    refresh,
  };
}
