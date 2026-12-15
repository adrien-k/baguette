import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { userIntegrationSettingsService } from '../feathers.js';
import { userIntegrationSettingsKeys } from '../queries/keys.js';
import { toastFeathersError } from '../utils/toastError.jsx';

/**
 * Current user's per-integration settings (default chat ID for Telegram bots,
 * allowed repositories for Slack apps and Telegram bots).
 */
export function useUserIntegrationSettings(enabled = true) {
  const query = useQuery({
    queryKey: userIntegrationSettingsKeys.list(),
    queryFn: async () => {
      const res = await userIntegrationSettingsService.find({ paginate: false });
      return Array.isArray(res) ? res : (res?.data ?? []);
    },
    enabled,
  });

  useEffect(() => {
    if (query.error) toastFeathersError('Failed to load integration settings', query.error);
  }, [query.error]);

  const settings = useMemo(() => query.data ?? [], [query.data]);

  const settingsByIntegrationId = useMemo(() => {
    const map = new Map();
    for (const row of settings) {
      if (row?.integration_id != null) {
        map.set(String(row.integration_id), row);
      }
    }
    return map;
  }, [settings]);

  const refetch = () => query.refetch().then(() => undefined);

  return {
    settings,
    settingsByIntegrationId,
    loading: enabled && query.isPending,
    refetch,
  };
}

/**
 * Current user's Slack account links (`slack_user_links` rows keyed by `integration_id`).
 */
export function useUserSlackLinks(enabled = true) {
  const query = useQuery({
    queryKey: userIntegrationSettingsKeys.slackLinks(),
    queryFn: async () => {
      const res = await userIntegrationSettingsService.slackLinks({});
      return Array.isArray(res) ? res : (res?.data ?? []);
    },
    enabled,
  });

  useEffect(() => {
    if (query.error) toastFeathersError('Failed to load Slack account links', query.error);
  }, [query.error]);

  const links = useMemo(() => query.data ?? [], [query.data]);

  const linkByIntegrationId = useMemo(() => {
    const map = new Map();
    for (const row of links) {
      if (row?.integration_id != null) {
        map.set(String(row.integration_id), row);
      }
    }
    return map;
  }, [links]);

  const refetch = () => query.refetch().then(() => undefined);

  return {
    links,
    linkByIntegrationId,
    loading: enabled && query.isPending,
    refetch,
  };
}
