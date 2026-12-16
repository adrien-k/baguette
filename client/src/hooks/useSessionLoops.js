import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { loopsService } from '../feathers.js';
import { loopKeys } from '../queries/keys.js';
import { toastError } from '../utils/toastError.jsx';

function isAbortedRequest(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'AbortError') return true;
  const code = err.code;
  return code === 20 || code === 'ABORT_ERR' || code === 'ERR_CANCELED';
}

const EMPTY_LOOPS = [];

function rowsFromFind(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data)) return result.data;
  return EMPTY_LOOPS;
}

/**
 * Loops tied to one session (`single_session`). Loop SSE events invalidate
 * `loopKeys` from `sseCacheBridge`.
 */
export function useSessionLoops(sessionId) {
  const active = sessionId != null && sessionId !== '';

  const query = useQuery({
    queryKey: loopKeys.list({ session_id: sessionId, single_session: true }),
    enabled: active,
    queryFn: () =>
      loopsService
        .find({ query: { session_id: sessionId, single_session: true, $limit: 50 } })
        .then(rowsFromFind),
  });

  useEffect(() => {
    if (!query.error || isAbortedRequest(query.error)) return;
    toastError('Failed to load tied loops', query.error);
  }, [query.error]);

  if (!active) return EMPTY_LOOPS;
  return query.data ?? EMPTY_LOOPS;
}
