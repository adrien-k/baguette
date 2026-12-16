import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queuedMessagesService } from '../feathers.js';
import { queuedMessageKeys } from '../queries/keys.js';
import { toastError } from '../utils/toastError.jsx';

function isAbortedRequest(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'AbortError') return true;
  const code = err.code;
  return code === 20 || code === 'ABORT_ERR' || code === 'ERR_CANCELED';
}

const EMPTY_QUEUE = [];

function rowsFromFind(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data)) return result.data;
  return EMPTY_QUEUE;
}

/**
 * Composer queue for one session, oldest first. Created/patched/removed
 * events merge into `queuedMessageKeys` from `sseCacheBridge`.
 */
export function useSessionQueuedMessages(sessionId) {
  const active = sessionId != null && sessionId !== '';

  const query = useQuery({
    queryKey: queuedMessageKeys.session(sessionId),
    enabled: active,
    queryFn: () =>
      queuedMessagesService
        .find({ query: { session_id: sessionId, $sort: { created_at: 1 }, $limit: 50 } })
        .then(rowsFromFind),
  });

  useEffect(() => {
    if (!query.error || isAbortedRequest(query.error)) return;
    toastError('Failed to load queued messages', query.error);
  }, [query.error]);

  if (!active) return EMPTY_QUEUE;
  return query.data ?? EMPTY_QUEUE;
}
