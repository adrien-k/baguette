import { useQuery } from '@tanstack/react-query';
import { sessionImagesService } from '../feathers.js';
import { sessionImageKeys } from '../queries/keys.js';
import { findAllPages } from '../utils/feathersFindAll.js';

const EMPTY_IMAGES = [];

/**
 * Session image rows for one session. Session-image SSE events invalidate
 * the session's image cache entries via the central `sseCacheBridge`.
 */
export function useSessionImages(sessionId, { enabled = true } = {}) {
  const active = enabled && sessionId != null;

  const query = useQuery({
    queryKey: sessionImageKeys.session(sessionId),
    queryFn: () => findAllPages(sessionImagesService, { session_id: sessionId }),
    enabled: active,
  });

  return {
    images: active ? (query.data ?? EMPTY_IMAGES) : EMPTY_IMAGES,
    loading: active && query.isPending,
    error: active ? query.error : null,
    reload: query.refetch,
  };
}
