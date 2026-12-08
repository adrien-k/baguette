import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sessionFilesService } from '../feathers.js';
import { sessionFileKeys } from '../queries/keys.js';
import { findAllPages } from '../utils/feathersFindAll.js';
import { toastError } from '../utils/toastError.jsx';

const EMPTY_FILES = [];

/**
 * Session file rows (user uploads and agent-saved downloads) for one session.
 * SSE events invalidate the cache via `sseCacheBridge`.
 */
export function useGetSessionFiles(sessionId, { enabled = true } = {}) {
  const active = enabled && sessionId != null;

  const query = useQuery({
    queryKey: sessionFileKeys.session(sessionId),
    queryFn: () =>
      findAllPages(sessionFilesService, {
        session_id: sessionId,
        $sort: { id: -1 },
      }),
    enabled: active,
  });

  useEffect(() => {
    if (query.error) toastError('Failed to load session files', query.error);
  }, [query.error]);

  return {
    files: active ? (query.data ?? EMPTY_FILES) : EMPTY_FILES,
    loading: active && query.isPending,
    reload: query.refetch,
  };
}
