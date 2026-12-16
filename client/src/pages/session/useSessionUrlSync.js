import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ALL_REPOS,
  GLOBAL_SCOPE,
  SHARED_SCOPE,
  agentsScopePathFromPathname,
  integrationIdFromPathname,
  integrationScope,
  isGlobalSession,
  isIntegrationPath,
  isLoopsPath,
  isSessionHomePathname,
} from '@baguette/shared/session-scope.js';
import { firstSessionBuilder } from '../../utils/sessionAgentList.js';
import { SIDE_PANEL_TAB_IDS, resolveSidePanelTab } from './sessionSidePanelTabs.js';
import { isGlobalSessionDisabledView } from './sessionViews.js';

/**
 * URL search params for view, agent, panel, and commit, plus repo-scope sync.
 */
export function useSessionUrlSync({
  pathname,
  repoId,
  repos,
  selectedRepo,
  setSelectedRepo,
  isNewSessionRoute,
  fromAllSessions,
  fromSharedWithMe,
  sessionFromHook,
  session,
  sessionLoading,
  sessionId,
  agentsForChat,
  primaryBuilder,
  primaryBuilderForChat,
  isMdUp,
  showTasks,
  setShowTasks,
  isSidePanelOpen,
  routeSessionId,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const viewParam = searchParams.get('view');
  const activeView = viewParam === 'logs' ? 'chat' : viewParam || 'chat';
  const chatViewOpen = activeView === 'chat';
  const agentParam = searchParams.get('agent');
  const panelParam = searchParams.get('panel');
  const diffCommitParam = searchParams.get('commit');
  const selectedDiffCommit = diffCommitParam && diffCommitParam !== 'all' ? diffCommitParam : 'all';

  const [defaultAgentForSession, setDefaultAgentForSession] = useState({
    sessionId: null,
    agentId: null,
  });
  const [lastSidePanelTab, setLastSidePanelTab] = useState('tasks');

  const activeAgent = useMemo(() => {
    if (!agentsForChat.length) return null;
    const parsedId = agentParam ? Number(agentParam) : null;
    if (parsedId != null && agentsForChat.some((a) => a.id === parsedId)) {
      return agentsForChat.find((a) => a.id === parsedId) ?? null;
    }
    if (defaultAgentForSession.sessionId === sessionId && defaultAgentForSession.agentId != null) {
      const existing = agentsForChat.find((a) => a.id === defaultAgentForSession.agentId);
      if (existing) return existing;
    }
    return firstSessionBuilder(agentsForChat) ?? primaryBuilderForChat ?? agentsForChat[0] ?? null;
  }, [agentsForChat, agentParam, defaultAgentForSession, primaryBuilderForChat, sessionId]);

  useEffect(() => {
    if (agentParam) {
      setDefaultAgentForSession((prev) => {
        if (prev.sessionId === null && prev.agentId === null) return prev;
        return { sessionId: null, agentId: null };
      });
      return;
    }
    if (sessionId == null || !activeAgent?.id) return;
    setDefaultAgentForSession((prev) => {
      if (prev.sessionId === sessionId && prev.agentId === activeAgent.id) return prev;
      return { sessionId, agentId: activeAgent.id };
    });
  }, [agentParam, sessionId, activeAgent?.id]);

  const sidePanelTab = useMemo(
    () => resolveSidePanelTab(panelParam, lastSidePanelTab),
    [panelParam, lastSidePanelTab]
  );

  useEffect(() => {
    if (panelParam && SIDE_PANEL_TAB_IDS.has(panelParam)) {
      setLastSidePanelTab(panelParam);
    }
  }, [panelParam]);

  const selectAgent = useCallback(
    (agent) => {
      if (!agent?.id) return;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('agent', String(agent.id));
          next.set('view', 'chat');
          next.delete('panel');
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const handleReviewerCleared = useCallback(() => {
    const fallback = firstSessionBuilder(agentsForChat) ?? primaryBuilder;
    if (fallback) selectAgent(fallback);
  }, [agentsForChat, primaryBuilder, selectAgent]);

  const sessionRepo = sessionFromHook?.repo_full_name;
  useEffect(() => {
    if (!isSessionHomePathname(pathname)) return;
    if (pathname === '/global') {
      if (selectedRepo !== GLOBAL_SCOPE) setSelectedRepo(GLOBAL_SCOPE);
      return;
    }
    if (pathname === '/shared') {
      if (selectedRepo !== SHARED_SCOPE) setSelectedRepo(SHARED_SCOPE);
      return;
    }
    if (isIntegrationPath(pathname)) {
      const scopeValue = integrationScope(integrationIdFromPathname(pathname));
      if (scopeValue && selectedRepo !== scopeValue) setSelectedRepo(scopeValue);
      return;
    }
    if (repoId) {
      if (!repos.length) return;
      const repo = repos.find((r) => String(r.id) === String(repoId));
      if (repo && selectedRepo !== repo.full_name) setSelectedRepo(repo.full_name);
      return;
    }
    if (pathname === '/' && selectedRepo !== ALL_REPOS) {
      setSelectedRepo(ALL_REPOS);
    }
  }, [pathname, repoId, repos, selectedRepo, setSelectedRepo]);

  useEffect(() => {
    if (!isLoopsPath(pathname)) return;
    const scopePath = agentsScopePathFromPathname(pathname);
    if (scopePath === '/global' || pathname.startsWith('/global/loops')) {
      if (selectedRepo !== GLOBAL_SCOPE) setSelectedRepo(GLOBAL_SCOPE);
      return;
    }
    if (scopePath === '/shared' || pathname.startsWith('/shared/loops')) {
      if (selectedRepo !== SHARED_SCOPE) setSelectedRepo(SHARED_SCOPE);
      return;
    }
    const repoMatch = scopePath.match(/^\/repos\/(\d+)/);
    if (repoMatch) {
      if (!repos.length) return;
      const repo = repos.find((r) => String(r.id) === String(repoMatch[1]));
      if (repo && selectedRepo !== repo.full_name) setSelectedRepo(repo.full_name);
      return;
    }
    if (selectedRepo !== ALL_REPOS) setSelectedRepo(ALL_REPOS);
  }, [pathname, repos, selectedRepo, setSelectedRepo]);

  useEffect(() => {
    if (isSessionHomePathname(pathname)) return;
    if (fromSharedWithMe) {
      if (selectedRepo !== SHARED_SCOPE) setSelectedRepo(SHARED_SCOPE);
      return;
    }
    if (fromAllSessions) {
      if (selectedRepo !== ALL_REPOS) setSelectedRepo(ALL_REPOS);
      return;
    }
    if (isIntegrationPath(pathname)) {
      const scopeValue = integrationScope(integrationIdFromPathname(pathname));
      if (scopeValue && selectedRepo !== scopeValue) setSelectedRepo(scopeValue);
      return;
    }
    if (agentsScopePathFromPathname(pathname).startsWith('/global')) {
      if (selectedRepo !== GLOBAL_SCOPE) setSelectedRepo(GLOBAL_SCOPE);
      return;
    }
    if (sessionFromHook?.integration_id != null) {
      const scopeValue = integrationScope(sessionFromHook.integration_id);
      if (scopeValue && selectedRepo !== scopeValue) setSelectedRepo(scopeValue);
      return;
    }
    if (isGlobalSession(sessionFromHook)) {
      if (selectedRepo !== GLOBAL_SCOPE) setSelectedRepo(GLOBAL_SCOPE);
      return;
    }
    if (!sessionRepo) return;
    if (selectedRepo !== sessionRepo) setSelectedRepo(sessionRepo);
  }, [
    pathname,
    fromAllSessions,
    fromSharedWithMe,
    sessionFromHook,
    sessionRepo,
    selectedRepo,
    setSelectedRepo,
  ]);

  const setSidePanelTab = useCallback(
    (tab, { openMobile = true } = {}) => {
      if (isNewSessionRoute || !SIDE_PANEL_TAB_IDS.has(tab)) return;
      setLastSidePanelTab(tab);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (activeView !== 'chat') next.set('view', activeView);
          else next.delete('view');
          next.set('panel', tab);
          return next;
        },
        { replace: true }
      );
      if (openMobile) setShowTasks(true);
    },
    [activeView, isNewSessionRoute, setSearchParams, setShowTasks]
  );

  const clearPanelFromUrl = useCallback(() => {
    setSearchParams(
      (prev) => {
        if (!prev.get('panel')) return prev;
        const next = new URLSearchParams(prev);
        next.delete('panel');
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams]);

  const hideSidePanel = useCallback(() => {
    if (isMdUp) return;
    setShowTasks(false);
    clearPanelFromUrl();
  }, [setShowTasks, isMdUp, clearPanelFromUrl]);

  const handleDiffCommitChange = useCallback(
    (sha) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('view', 'diff');
          if (sha && sha !== 'all') next.set('commit', sha);
          else next.delete('commit');
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const handleSelectCommitFromSidebar = useCallback(
    (sha) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('view', 'diff');
          if (sha && sha !== 'all') next.set('commit', sha);
          else next.delete('commit');
          if (!isMdUp) next.delete('panel');
          return next;
        },
        { replace: true }
      );
      if (!isMdUp) setShowTasks(false);
    },
    [setSearchParams, isMdUp, setShowTasks]
  );

  const toggleSidePanel = useCallback(() => {
    if (showTasks) {
      setShowTasks(false);
      clearPanelFromUrl();
      return;
    }
    const tab =
      activeView === 'diff' && sidePanelTab !== 'files' && sidePanelTab !== 'commits'
        ? 'files'
        : sidePanelTab;
    setSidePanelTab(tab, { openMobile: true });
  }, [activeView, showTasks, setShowTasks, clearPanelFromUrl, setSidePanelTab, sidePanelTab]);

  const setView = useCallback(
    (view) => {
      if (isNewSessionRoute) return;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams();
          if (view !== 'chat') next.set('view', view);
          const prevPanel = prev.get('panel');
          const panelIsValid = prevPanel && SIDE_PANEL_TAB_IDS.has(prevPanel);
          if (view === 'diff') {
            if (showTasks) {
              const keepFilesOrCommits = prevPanel === 'files' || prevPanel === 'commits';
              next.set('panel', keepFilesOrCommits && panelIsValid ? prevPanel : 'files');
            }
            const commit = prev.get('commit');
            if (commit) next.set('commit', commit);
          } else if (panelIsValid) {
            next.set('panel', prevPanel);
          }
          return next;
        },
        { replace: true }
      );
    },
    [isNewSessionRoute, setSearchParams, showTasks]
  );

  const handleViewTabClick = useCallback(
    (id) => {
      if (
        id === 'diff' &&
        activeView === 'diff' &&
        isSidePanelOpen &&
        (sidePanelTab === 'files' || sidePanelTab === 'commits')
      ) {
        setSidePanelTab(sidePanelTab === 'files' ? 'commits' : 'files', { openMobile: true });
        return;
      }
      setView(id);
    },
    [activeView, isSidePanelOpen, sidePanelTab, setSidePanelTab, setView]
  );

  useEffect(() => {
    if (viewParam !== 'logs') return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('view');
        next.set('panel', 'logs');
        return next;
      },
      { replace: true }
    );
    setShowTasks(true);
  }, [routeSessionId, viewParam, setSearchParams, setShowTasks]);

  useEffect(() => {
    if (panelParam === 'preview') {
      if (!isNewSessionRoute && sessionLoading && !(session ?? sessionFromHook)) return;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('panel');
          next.set('view', 'preview');
          return next;
        },
        { replace: true }
      );
      return;
    }
    const sessionForView = session ?? sessionFromHook;
    if (
      sessionForView &&
      isGlobalSession(sessionForView) &&
      isGlobalSessionDisabledView(viewParam)
    ) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('view');
          next.delete('commit');
          return next;
        },
        { replace: true }
      );
      return;
    }
    if (panelParam && SIDE_PANEL_TAB_IDS.has(panelParam)) {
      setShowTasks(true);
    }
  }, [
    routeSessionId,
    activeView,
    panelParam,
    viewParam,
    isNewSessionRoute,
    session,
    sessionFromHook,
    sessionLoading,
    setSearchParams,
    setShowTasks,
  ]);

  return {
    activeView,
    chatViewOpen,
    activeAgent,
    selectAgent,
    handleReviewerCleared,
    sidePanelTab,
    setSidePanelTab,
    hideSidePanel,
    toggleSidePanel,
    selectedDiffCommit,
    handleDiffCommitChange,
    handleSelectCommitFromSidebar,
    setView,
    handleViewTabClick,
  };
}
