import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { mcpClientsService } from '../feathers.js';
import { mcpClientKeys } from '../queries/keys.js';
import { toastFeathersError } from '../utils/toastError.jsx';

export function useMcpClients(enabled = true) {
  const query = useQuery({
    queryKey: mcpClientKeys.list(),
    queryFn: async () => {
      const res = await mcpClientsService.find({ paginate: false });
      return Array.isArray(res) ? res : (res?.data ?? []);
    },
    enabled,
  });

  useEffect(() => {
    if (query.error) toastFeathersError('Failed to load MCP clients', query.error);
  }, [query.error]);

  const clients = useMemo(() => query.data ?? [], [query.data]);

  return {
    clients,
    loading: enabled && query.isPending,
    refetch: () => query.refetch().then(() => undefined),
  };
}
