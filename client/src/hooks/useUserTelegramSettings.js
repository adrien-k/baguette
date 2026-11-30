import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { userTelegramSettingsService } from '../feathers.js';
import { userTelegramSettingsKeys } from '../queries/keys.js';
import { toastFeathersError } from '../utils/toastError.jsx';

/**
 * Current user's Telegram preferences (handle, default chat ID, allowed repos,
 * and optional inbound SDK/model/params override).
 */
export function useUserTelegramSettings(enabled = true) {
  const query = useQuery({
    queryKey: userTelegramSettingsKeys.me(),
    queryFn: () => userTelegramSettingsService.get('me'),
    enabled,
  });

  useEffect(() => {
    if (query.error) toastFeathersError('Failed to load Telegram settings', query.error);
  }, [query.error]);

  const refetch = () => query.refetch().then(() => undefined);

  return {
    settings: query.data ?? null,
    loading: enabled && query.isPending,
    refetch,
  };
}
