import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useGetUserSessions } from '../hooks/useGetUserSessions.js';
import { useDebouncedCallback } from '../hooks/useDebouncedCallback.js';
import { useSessionListFilters } from '../hooks/useSessionListFilters.js';
import { usePublishRealtimeScope } from '../queries/realtimeScope.js';
import { requestNotificationPermission } from '../utils/notifications.js';
import { useSessionNotifications } from '../hooks/useSessionNotifications.jsx';
import { useRepoContext } from './RepoContext.jsx';
import { useCurrentUser } from './CurrentUserContext.jsx';
import {
  mergeSessionsListQuery,
  sessionsListQueryFromPath,
} from '@baguette/shared/session-list-query.js';
import { normalizeListScope } from '@baguette/shared/session-sharing.js';

const SESSION_LIST_SEARCH_DEBOUNCE_MS = 300;

const SessionsContext = createContext(null);

export function SessionsProvider({ children }) {
  const location = useLocation();
  const { repos } = useRepoContext() ?? {};
  const { currentUser } = useCurrentUser();
  const sessionListFilters = useSessionListFilters();
  const [debouncedSearchQ, setDebouncedSearchQ] = useState(sessionListFilters.searchText);
  const [debounceSearchQ] = useDebouncedCallback(
    setDebouncedSearchQ,
    SESSION_LIST_SEARCH_DEBOUNCE_MS
  );
  useEffect(() => {
    debounceSearchQ(sessionListFilters.searchText);
  }, [sessionListFilters.searchText, debounceSearchQ]);

  const listQuery = useMemo(
    () =>
      mergeSessionsListQuery(sessionsListQueryFromPath(location.pathname), {
        q: debouncedSearchQ,
        hideLoops: sessionListFilters.hideLoops,
        hideArchived: sessionListFilters.hideArchived,
        hideBots: sessionListFilters.hideBots,
      }),
    [
      location.pathname,
      debouncedSearchQ,
      sessionListFilters.hideLoops,
      sessionListFilters.hideArchived,
      sessionListFilters.hideBots,
    ]
  );
  const listScope = normalizeListScope(listQuery.list_scope);
  const { sessions, loading, refetch, hasMore, loadMore } = useGetUserSessions(listQuery);

  // Feeds the SSE cache bridge so it can evaluate list filters outside React.
  usePublishRealtimeScope(repos, currentUser?.id);

  useSessionNotifications(sessions, loading);

  return (
    <SessionsContext.Provider
      value={{
        sessions,
        refetch,
        loading,
        hasMore,
        loadMore,
        listScope,
        sessionListFilters,
        sessionListSearchQ: debouncedSearchQ,
        requestNotificationPermission,
      }}
    >
      {children}
    </SessionsContext.Provider>
  );
}

export function useSessionsContext() {
  const ctx = useContext(SessionsContext);
  if (!ctx) throw new Error('useSessionsContext must be used within SessionsProvider');
  return ctx;
}
