import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { parseUsageAgentTypeFilter } from '@baguette/shared/usage-agent-type.js';
import { parseUsageDays } from '../utils/usageSeries.js';
import { usePersistentState } from './usePersistentState.js';

export const USAGE_FILTERS_STORAGE_KEY = 'usage-filters';

const FILTER_PARAM_KEYS = ['days', 'repo', 'agent_type', 'user_id', 'model'];

function defaultDaysString() {
  return '30';
}

export function usageFiltersFromSearchParams(searchParams) {
  const days = parseUsageDays(searchParams.get('days'));
  return {
    days,
    repo: searchParams.get('repo') || '',
    model: searchParams.get('model') || '',
    userId: searchParams.get('user_id') || '',
    agentType:
      parseUsageAgentTypeFilter({
        agent_type: searchParams.get('agent_type'),
        kind: searchParams.get('kind'),
      }) || '',
  };
}

function hasUsageFilterParams(searchParams) {
  return FILTER_PARAM_KEYS.some((k) => searchParams.has(k));
}

function persistFiltersFromPatch(patch, setters) {
  if (patch.days !== undefined) {
    const value = patch.days ? String(parseUsageDays(patch.days)) : defaultDaysString();
    setters.setStoredDays(value);
  }
  if (patch.repo !== undefined) setters.setStoredRepo(patch.repo || '');
  if (patch.agent_type !== undefined) setters.setStoredAgentType(patch.agent_type || '');
  if (patch.user_id !== undefined) setters.setStoredUserId(patch.user_id || '');
  if (patch.model !== undefined) setters.setStoredModel(patch.model || '');
}

/**
 * Usage page filters (URL) and breakdown dimension (localStorage).
 * Visiting `/usage` with no query restores the last filter set from this device.
 */
export function useUsagePageState() {
  const [searchParams, setSearchParams] = useSearchParams();
  const persist = usePersistentState(USAGE_FILTERS_STORAGE_KEY);
  const [dimension, setDimension] = persist.useState('dimension', 'repo');
  const hydratedRef = useRef(false);

  const [, setStoredDays] = persist.useState('days', defaultDaysString());
  const [, setStoredRepo] = persist.useState('repo', '');
  const [, setStoredAgentType] = persist.useState('agent_type', '');
  const [, setStoredUserId] = persist.useState('user_id', '');
  const [, setStoredModel] = persist.useState('model', '');

  const filters = usageFiltersFromSearchParams(searchParams);

  useEffect(() => {
    if (searchParams.get('tab') === 'pricing') return;
    if (hydratedRef.current) return;
    hydratedRef.current = true;

    const setters = {
      setStoredDays,
      setStoredRepo,
      setStoredAgentType,
      setStoredUserId,
      setStoredModel,
    };

    if (!hasUsageFilterParams(searchParams)) {
      const snap = persist.store;
      const next = new URLSearchParams(searchParams);
      const daysVal = snap.days != null ? String(parseUsageDays(snap.days)) : defaultDaysString();
      next.set('days', daysVal);
      for (const key of ['repo', 'agent_type', 'user_id', 'model']) {
        const val = snap[key];
        if (val) next.set(key, String(val));
      }
      setSearchParams(next, { replace: true });
      return;
    }

    persistFiltersFromPatch(
      {
        days: String(filters.days),
        repo: filters.repo,
        agent_type: filters.agentType,
        user_id: filters.userId,
        model: filters.model,
      },
      setters
    );
  }, [
    searchParams,
    setSearchParams,
    persist.store,
    filters.days,
    filters.repo,
    filters.agentType,
    filters.userId,
    filters.model,
    setStoredDays,
    setStoredRepo,
    setStoredAgentType,
    setStoredUserId,
    setStoredModel,
  ]);

  const setFilter = useCallback(
    (patch) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(patch)) {
        if (!value) next.delete(key);
        else next.set(key, value);
      }
      if (patch.agent_type !== undefined) next.delete('kind');
      setSearchParams(next, { replace: true });
      persistFiltersFromPatch(patch, {
        setStoredDays,
        setStoredRepo,
        setStoredAgentType,
        setStoredUserId,
        setStoredModel,
      });
    },
    [
      searchParams,
      setSearchParams,
      setStoredDays,
      setStoredRepo,
      setStoredAgentType,
      setStoredUserId,
      setStoredModel,
    ]
  );

  return {
    ...filters,
    dimension,
    setDimension,
    setFilter,
  };
}
