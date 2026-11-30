import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { integrationsService } from '../feathers.js';
import { integrationKeys } from '../queries/keys.js';
import { feathersFind } from '../queries/feathersFinders.js';
import { toastFeathersError } from '../utils/toastError.jsx';

/**
 * Integrations belonging to the current user (e.g. Telegram bots).
 * Realtime created/patched/removed events are applied by `sseCacheBridge`.
 */
export function useIntegrations(enabled = true) {
  const query = useQuery({
    queryKey: integrationKeys.list(),
    queryFn: () => feathersFind(integrationsService, { $limit: 100 }),
    enabled,
  });

  useEffect(() => {
    if (query.error) toastFeathersError('Failed to load integrations', query.error);
  }, [query.error]);

  const refetch = () => query.refetch().then(() => undefined);

  return {
    integrations: query.data ?? [],
    loading: enabled && query.isPending,
    refetch,
  };
}
