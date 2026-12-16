import { useQuery } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { sessionKeys } from '../queries/keys.js';

/**
 * Limited description projection for the standalone description page
 * (`/session/:id/description`). Loads for any signed-in user — the session
 * does not have to be shared with the viewer.
 */
export function useSessionDescription(sessionId) {
  const active = sessionId != null && sessionId !== '';

  const query = useQuery({
    queryKey: sessionKeys.description(sessionId),
    enabled: active,
    retry: false,
    queryFn: () => sessionsService.getDescription(sessionId),
  });

  if (!active) {
    return { loading: false, error: null, description: null };
  }

  return {
    loading: query.isPending,
    error: query.error ?? null,
    description: query.error ? null : (query.data ?? null),
  };
}
