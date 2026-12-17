import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { PushApprovalUiProvider } from '../context/PushApprovalUiContext.jsx';
import { useSessionsContext } from '../context/SessionsContext.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { toastError } from '../utils/toastError.jsx';
import { sessionsService } from '../feathers.js';
import StartSubagentModal from '../components/StartSubagentModal.jsx';
import {
  sessionActivityAt,
  sessionNeedsLastViewedUpdate,
} from '@baguette/shared/session-unread.js';
import { countsTowardReviewTab } from '@baguette/shared/session-issues.js';
import { useGetSession } from '../hooks/useGetSession.js';
import { useGetMessages } from '../hooks/useGetMessages.js';
import { useSessionAgents } from '../hooks/useSessionAgents.js';
import { useGetSessionIssues } from '../hooks/useGetSessionIssues.js';
import { usePersistentState } from '../hooks/usePersistentState.js';
import { useWorkspaceHeaderEntity } from '../hooks/useWorkspaceHeaderEntity.js';
import SessionListRail from './session/SessionListRail.jsx';
import SessionWorkspaceHeader from './session/SessionWorkspaceHeader.jsx';
import SessionStatusBanners from './session/SessionStatusBanners.jsx';
import SessionViewTabs from './session/SessionViewTabs.jsx';
import SessionWorkspaceModals from './session/SessionWorkspaceModals.jsx';
import SessionMainViews from './session/SessionMainViews.jsx';
import SessionSidePanelColumn from './session/SessionSidePanelColumn.jsx';
import { useSessionAddBuilder } from './session/useSessionAddBuilder.js';
import { useSessionAgentControls } from './session/useSessionAgentControls.js';
import { useSessionCreationHandler } from './session/useSessionCreationHandler.js';
import { useSessionDiffPane } from './session/useSessionDiffPane.js';
import { useSessionPushFlow } from './session/useSessionPushFlow.js';
import { useSessionTaskActions } from './session/useSessionTaskActions.js';
import { useSessionUrlSync } from './session/useSessionUrlSync.js';
import { SESSION_VIEWS } from './session/sessionViews.js';
import { nextVisibleSession } from './session/sessionListDisplay.js';
import { enrichChatMessages } from '../utils/enrichChatMessages.js';
import { mergeAgentsWithSessionEmbeds } from '../utils/sessionAgents.js';
import { useSessionColumnLayout } from '../hooks/useSessionColumnLayout.js';
import { useCursorModelPrefs } from '../hooks/useAgentPreferences.js';
import {
  integrationIdFromPathname,
  isGlobalSession,
  isAllSessionsPath,
  isIntegrationPath,
  isSharedWithMePath,
  isNewSessionRouteId,
  isLoopHomePathname,
  isNewLoopRouteId,
  isSessionHomePathname,
} from '@baguette/shared/session-scope.js';
import { sortSessionsForList } from '@baguette/shared/session-sort.js';
import { useFilterRoutes } from '../hooks/useFilterRoutes.js';
import NotFound from './NotFound.jsx';
import { isFeathersNotFound } from '../utils/feathersErrors.js';
import { SESSION_MAIN_MIN_WIDTH } from '../utils/sessionLayout.js';
import { isSessionPushToolReadonly } from '../utils/sessionPushGitStatus.js';
import { parseMessageRow } from '@baguette/shared/parse-message-row.ts';

export default function Session() {
  const { id: routeSessionId, repoId, loopId: routeLoopId } = useParams();
  const location = useLocation();
  const { pathname } = location;
  const isNewSessionRoute = isNewSessionRouteId(routeSessionId) || isSessionHomePathname(pathname);
  const isNewLoopRoute = isNewLoopRouteId(routeLoopId) || isLoopHomePathname(pathname);
  const fromAllSessions = isAllSessionsPath(pathname);
  const fromSharedWithMe = isSharedWithMePath(pathname);
  const isGlobalSessionsRoute = pathname.startsWith('/global/');
  const groupIntegrations =
    fromAllSessions || fromSharedWithMe || pathname === '/global' || isGlobalSessionsRoute;
  const isIntegrationRoute = isIntegrationPath(pathname);
  const activeIntegrationId = integrationIdFromPathname(pathname);
  const { getIntegrationById } = useIntegrationsContext();
  const activeIntegration =
    activeIntegrationId != null ? getIntegrationById(activeIntegrationId) : null;
  const {
    homeUrl,
    loopsHomeUrl,
    sessionUrl,
    sessionNewUrl,
    loopEditUrl,
    loopNewUrl,
    isLoopsView,
    showRepoDetails,
  } = useFilterRoutes();
  const navigate = useNavigate();
  const {
    sessions,
    hasMore: hasMoreSessions,
    loadMore: loadMoreSessions,
    refetch: refetchSessions,
    listScope,
    sessionListFilters,
    sessionListSearchQ,
    loading: sessionsLoading,
  } = useSessionsContext();
  const { selectedRepo, setSelectedRepo, repos } = useRepoContext();
  const [showTasks, setShowTasks] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches
  );
  const {
    isMdUp,
    isSidebarOpen,
    isSidePanelOpen,
    showSidebar,
    setShowSidebar,
    sessionsSidebarElRef,
    sidePanelElRef,
    sessionsSidebarResizing,
    sessionsSidebarWidth,
    setSessionsSidebarWidth,
    sidePanelWidth,
    setSidePanelWidth,
    handleSessionsSidebarResizeStart,
    handleSidePanelResizeStart,
  } = useSessionColumnLayout({ isNewSessionRoute, isLoopsView, showTasks });

  const {
    session: sessionFromHook,
    loading: sessionLoading,
    error: sessionLoadError,
  } = useGetSession(isNewSessionRoute ? null : routeSessionId);
  const sessionId = useMemo(() => {
    if (isNewSessionRoute || !routeSessionId) return null;
    const parsed = Number(routeSessionId);
    return Number.isFinite(parsed) ? parsed : null;
  }, [isNewSessionRoute, routeSessionId]);
  const { agents, loading: agentsLoading, primaryBuilder, reviewer } = useSessionAgents(sessionId);
  const agentsForChat = useMemo(
    () => mergeAgentsWithSessionEmbeds(agents, sessionFromHook?.agents),
    [agents, sessionFromHook?.agents]
  );
  const primaryBuilderForChat = useMemo(
    () =>
      agentsForChat.find((a) => a.is_primary) ??
      agentsForChat.find((a) => a.agent_type === 'builder') ??
      primaryBuilder,
    [agentsForChat, primaryBuilder]
  );
  const [sessionOverride, setSession] = useState(null);
  const fetchedSession = useMemo(() => {
    if (sessionOverride && String(sessionOverride.id) === String(routeSessionId)) {
      return { ...(sessionFromHook || {}), ...sessionOverride };
    }
    return sessionFromHook;
  }, [sessionOverride, sessionFromHook, routeSessionId]);
  const {
    entity: session,
    headerEntity: headerSession,
    awaiting: awaitingSession,
  } = useWorkspaceHeaderEntity({
    routeId: routeSessionId,
    isNewRoute: isNewSessionRoute,
    fetched: fetchedSession,
    list: sessions,
  });
  const gitSession = session ?? sessionFromHook;

  const {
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
  } = useSessionUrlSync({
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
  });

  const {
    messages: hookMessages,
    loading: messagesLoading,
    loadMore,
    loadingMore,
    hasMore,
  } = useGetMessages(sessionId, activeAgent?.id ?? null, {
    skip: Boolean(sessionId) && agentsLoading && agents.length === 0,
  });
  const shouldLoadSessionIssues = activeView === 'review';
  const { issues: sessionIssues, loading: sessionIssuesLoading } = useGetSessionIssues(sessionId, {
    enabled: shouldLoadSessionIssues,
  });
  const openIssuesTabCount = useMemo(() => {
    if (shouldLoadSessionIssues) {
      return sessionIssues.filter(countsTowardReviewTab).length;
    }
    return session?.open_issues_count ?? 0;
  }, [shouldLoadSessionIssues, sessionIssues, session?.open_issues_count]);

  const diffPane = useSessionDiffPane({
    gitSession,
    sidePanelTab,
    activeView,
    selectedDiffCommit,
    isMdUp,
    setShowTasks,
  });
  const pushFlow = useSessionPushFlow({
    session,
    sessionId,
    gitSession,
    repos,
    routeSessionId,
    isNewSessionRoute,
    sessionFromHook,
  });
  const taskActions = useSessionTaskActions({
    session,
    sessionId,
    gitSession,
    routeSessionId,
    setShowTasks,
  });
  const {
    configOptions,
    pendingAgentConfigId,
    switchingAgentSdk,
    handleModelChange,
    handleAgentConfigChangeRequest,
    handleAgentSdkSwitchCancel,
    handleAgentSdkSwitchConfirm,
  } = useSessionAgentControls({ session, activeAgent });
  const creation = useSessionCreationHandler({
    isLoopsView,
    selectedRepo,
    listScope,
    fromSharedWithMe,
    routeLoopId,
    isNewLoopRoute,
    isNewSessionRoute,
    pathname,
    fromAllSessions,
    isGlobalSessionsRoute,
    repoId,
    repos,
    session,
    navigate,
    sessionUrl,
    sessionNewUrl,
    loopNewUrl,
    routeSessionId,
  });
  const { cursorModelPrefs, setCursorModelPref } = useCursorModelPrefs();
  const [showBaguetteConfigModal, setShowBaguetteConfigModal] = useState(false);
  const [error, setError] = useState(null);

  const rawMessages = useMemo(() => (hookMessages || []).map(parseMessageRow), [hookMessages]);
  const messages = useMemo(() => enrichChatMessages(rawMessages), [rawMessages]);
  const systemPrompt = useMemo(
    () => rawMessages.find((m) => m.type === 'system' && m.subtype === 'prompt')?.content,
    [rawMessages]
  );
  const agentLabelById = useMemo(() => {
    const map = new Map();
    for (const agent of agentsForChat) {
      map.set(agent.id, { name: agent.name, agent_type: agent.agent_type });
    }
    return map;
  }, [agentsForChat]);

  const switchingSession = !!sessionId && !isNewSessionRoute && session?.id !== sessionId;
  const agentsPending = Boolean(sessionId) && agentsLoading && agents.length === 0;
  const chatLoading = switchingSession || agentsPending || messagesLoading;

  const activeViewTabRef = useRef(null);
  const viewTabsScrollRef = useRef(null);
  const prevMessagesLengthRef = useRef(null);
  useEffect(() => {
    if (loadingMore) {
      prevMessagesLengthRef.current = messages.length;
    } else if (prevMessagesLengthRef.current !== null) {
      if (messages.length === prevMessagesLengthRef.current && hasMore) {
        loadMore();
      }
      prevMessagesLengthRef.current = null;
    }
  }, [loadingMore, messages.length, hasMore, loadMore]);

  useEffect(() => {
    setSession(null);
    setError(null);
  }, [routeSessionId]);

  useEffect(() => {
    const onAppError = (msg) => {
      const text = msg.message || 'Something went wrong';
      const shortText = text.split('\n')[0]?.trim() || text;
      toastError(shortText, new Error(text));
      if (msg.sessionId && sessionId && msg.sessionId === sessionId) {
        setError(shortText);
      }
    };
    sessionsService.on('app:error', onAppError);
    return () => sessionsService.off('app:error', onAppError);
  }, [sessionId]);

  useEffect(() => {
    if (isNewSessionRoute || !routeSessionId || sessionLoading || sessionFromHook) return;
    if (!sessionLoadError || isFeathersNotFound(sessionLoadError)) return;
    toastError('Failed to load session', sessionLoadError);
    navigate(homeUrl);
  }, [
    isNewSessionRoute,
    routeSessionId,
    sessionLoading,
    sessionFromHook,
    sessionLoadError,
    navigate,
    homeUrl,
  ]);

  useEffect(() => {
    if (isNewSessionRoute || sessionLoading || !sessionFromHook?.id) return;
    if (String(sessionFromHook.id) !== String(routeSessionId)) return;
    if (!sessionNeedsLastViewedUpdate(sessionFromHook)) return;
    const activityAt = sessionActivityAt(sessionFromHook);
    sessionsService
      .patch(sessionFromHook.id, { last_viewed_at: activityAt })
      .then((updated) => {
        if (updated?.id == null) return;
        sessionsService.emit('patched', updated);
      })
      .catch(() => {});
  }, [isNewSessionRoute, sessionLoading, sessionFromHook, routeSessionId]);

  const listPersist = usePersistentState('session-list');
  const [lastOpenedSessionId, setLastOpenedSessionId] = listPersist.useState(
    'last-opened-id',
    null
  );
  useEffect(() => {
    if (isNewSessionRoute || !routeSessionId) return;
    setLastOpenedSessionId(String(routeSessionId));
  }, [isNewSessionRoute, routeSessionId, setLastOpenedSessionId]);

  const sidebarSessions = useMemo(() => {
    if (isNewSessionRoute || !session) return sessions;
    const readonly =
      !!session.archived_at || session.status === 'archiving' || session.status === 'archived';
    if (readonly && !sessions.some((s) => String(s.id) === String(routeSessionId))) {
      return sortSessionsForList([session, ...sessions.filter((s) => s.id !== session.id)]);
    }
    return sessions;
  }, [session, sessions, routeSessionId, isNewSessionRoute]);

  const handleSessionDeletedPermanently = useCallback(() => {
    refetchSessions({ silent: true });
    const firstSession = nextVisibleSession({
      sessions,
      sessionId: routeSessionId,
      session,
      repoId,
      fromAllSessions,
      fromSharedWithMe,
    });
    navigate(firstSession ? sessionUrl(firstSession.id) : homeUrl);
  }, [
    sessions,
    routeSessionId,
    session,
    repoId,
    fromAllSessions,
    fromSharedWithMe,
    navigate,
    sessionUrl,
    homeUrl,
    refetchSessions,
  ]);

  const mobilePreferList =
    !isMdUp && (isSessionHomePathname(pathname) || isLoopHomePathname(pathname));
  const highlightNewCreate =
    !mobilePreferList && (isLoopsView ? isNewLoopRoute : isNewSessionRoute);
  const showWorkspaceHeader =
    !mobilePreferList &&
    (isLoopsView
      ? isNewLoopRoute || Boolean(creation.loopWorkspace.loop)
      : isNewSessionRoute || Boolean(session));
  const isReadonly =
    !isNewSessionRoute &&
    (!!gitSession?.archived_at ||
      gitSession?.status === 'archiving' ||
      gitSession?.status === 'archived');
  const isArchiving =
    !isNewSessionRoute && !gitSession?.archived_at && gitSession?.status === 'archiving';
  const globalSessionViewDisabled = isGlobalSession(session);
  const viewTabStripKey = SESSION_VIEWS.map((v) => v.id).join(',');
  const loopTabActive = isNewLoopRoute ? 'edit' : creation.loopWorkspace.activeTab || 'overview';
  const pushToolReadonly = isSessionPushToolReadonly(gitSession);

  const addBuilder = useSessionAddBuilder({
    gitSession,
    primaryBuilderForChat,
    selectAgent,
    isReadonly,
    routeSessionId,
    location,
    navigate,
    sessionUrl,
  });

  const scrollActiveViewTabIntoView = useCallback(() => {
    const tab = activeViewTabRef.current;
    const scroller = viewTabsScrollRef.current;
    if (!tab || !scroller) return;
    const pad = 12;
    const scrollRect = scroller.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    const tabStart = tabRect.left - scrollRect.left + scroller.scrollLeft;
    const tabEnd = tabStart + tabRect.width;
    const viewStart = scroller.scrollLeft;
    const viewEnd = viewStart + scroller.clientWidth;
    if (tabStart < viewStart + pad) {
      scroller.scrollLeft = Math.max(0, tabStart - pad);
    } else if (tabEnd > viewEnd - pad) {
      scroller.scrollLeft = tabEnd - scroller.clientWidth + pad;
    }
  }, []);

  useLayoutEffect(() => {
    if (isNewSessionRoute) return;
    scrollActiveViewTabIntoView();
    const frame = requestAnimationFrame(() => {
      scrollActiveViewTabIntoView();
      requestAnimationFrame(scrollActiveViewTabIntoView);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeView, isNewSessionRoute, routeSessionId, viewTabStripKey, scrollActiveViewTabIntoView]);

  const handleViewBaguetteConfig = useCallback(() => {
    setShowBaguetteConfigModal(true);
  }, []);

  const suppressOpenSessionUnread =
    !isNewSessionRoute &&
    !sessionLoading &&
    String(sessionFromHook?.id ?? '') === String(routeSessionId) &&
    sessionNeedsLastViewedUpdate(sessionFromHook);

  const sessionNotFound =
    !isNewSessionRoute &&
    routeSessionId &&
    !sessionLoading &&
    !sessionFromHook &&
    isFeathersNotFound(sessionLoadError);

  if (sessionNotFound) {
    return (
      <div className="flex-1 min-h-0 overflow-auto">
        <NotFound
          title="Session not found"
          message="This session may have been deleted or you may not have access to it."
        />
      </div>
    );
  }

  if (isLoopsView && creation.loopWorkspace.loopNotFound) {
    return (
      <div className="flex-1 min-h-0 overflow-auto">
        <NotFound
          title="Loop not found"
          message="This loop may have been deleted or you may not have access to it."
        />
      </div>
    );
  }

  const selectedDiffFilePath =
    diffPane.diffViewActive && diffPane.sessionDiffFileByFile ? diffPane.diffSelectorFile : null;

  return (
    <PushApprovalUiProvider
      pushModalOpen={pushFlow.showPushModal}
      openAgentPushApproval={pushFlow.applyPushRequest}
    >
      <div className="flex-1 min-h-0 flex flex-col">
        {showWorkspaceHeader && (
          <SessionWorkspaceHeader
            isLoopsView={isLoopsView}
            routeLoopId={routeLoopId}
            loopWorkspace={creation.loopWorkspace}
            isNewLoopRoute={isNewLoopRoute}
            loopsHomeUrl={loopsHomeUrl}
            showRepoDetails={showRepoDetails}
            isNewSessionRoute={isNewSessionRoute}
            isIntegrationRoute={isIntegrationRoute}
            activeIntegration={activeIntegration}
            homeUrl={homeUrl}
            headerSession={headerSession}
            isMdUp={isMdUp}
            loopEditUrl={loopEditUrl}
            handlePush={pushFlow.handlePush}
            pushing={pushFlow.pushing}
            commitsToPush={pushFlow.commitsToPush}
            pushToolReadonly={pushToolReadonly}
            session={session}
            prInfo={pushFlow.prInfo}
          />
        )}

        <SessionStatusBanners
          session={session}
          isArchiving={isArchiving}
          isReadonly={isReadonly}
          error={error}
          onDismissError={() => setError(null)}
        />

        <div className="flex flex-1 min-h-0 overflow-hidden relative">
          <SessionListRail
            sessionsSidebarElRef={sessionsSidebarElRef}
            mobilePreferList={mobilePreferList}
            sessionsSidebarResizing={sessionsSidebarResizing}
            showSidebar={showSidebar}
            isSidebarOpen={isSidebarOpen}
            sessionsSidebarWidth={sessionsSidebarWidth}
            isSidebarOpenForResize={isSidebarOpen}
            onSessionsSidebarResizeStart={(event) =>
              handleSessionsSidebarResizeStart(event, sessionsSidebarWidth, setSessionsSidebarWidth)
            }
            homeUrl={homeUrl}
            loopsHomeUrl={loopsHomeUrl}
            isLoopsView={isLoopsView}
            isIntegrationRoute={isIntegrationRoute}
            highlightNewCreate={highlightNewCreate}
            onNewLoop={creation.openNewLoop}
            onNewSession={creation.openNewSession}
            loopsLoaded={creation.loopsLoaded}
            loops={creation.loops}
            routeLoopId={routeLoopId}
            isNewLoopRoute={isNewLoopRoute}
            mobilePreferListForHighlight={mobilePreferList}
            reloadLoops={creation.reloadLoops}
            onDeleteLoop={creation.loopWorkspace.handleDeleteLoop}
            sidebarSessions={sidebarSessions}
            routeSessionId={routeSessionId}
            routeAgentId={chatViewOpen ? (activeAgent?.id ?? null) : null}
            autoExpandId={lastOpenedSessionId}
            isMobileList={!isMdUp}
            isNewSessionRoute={isNewSessionRoute}
            suppressOpenSessionUnread={suppressOpenSessionUnread}
            hasMoreSessions={hasMoreSessions}
            sessionsLength={sessions.length}
            onLoadMoreSessions={loadMoreSessions}
            listScope={listScope}
            onAddBuilder={addBuilder.handleAddBuilderFromSidebar}
            showAddBuilder={!isNewSessionRoute}
            sessionListFilters={sessionListFilters}
            sessionListSearchQ={sessionListSearchQ}
            sessionsLoading={sessionsLoading}
            groupIntegrations={groupIntegrations}
          />

          <div
            className={`${mobilePreferList ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 flex-col md:min-w-[var(--session-main-min-w)]`}
            style={{ '--session-main-min-w': `${SESSION_MAIN_MIN_WIDTH}px` }}
          >
            <SessionViewTabs
              isLoopsView={isLoopsView}
              isSidebarOpen={isSidebarOpen}
              onToggleSidebar={() => setShowSidebar(!isSidebarOpen)}
              loopTabActive={loopTabActive}
              isNewLoopRoute={isNewLoopRoute}
              onLoopTabChange={creation.loopWorkspace.setLoopTab}
              viewTabsScrollRef={viewTabsScrollRef}
              activeViewTabRef={activeViewTabRef}
              globalSessionViewDisabled={globalSessionViewDisabled}
              isNewSessionRoute={isNewSessionRoute}
              activeView={activeView}
              onViewTabClick={handleViewTabClick}
              openIssuesTabCount={openIssuesTabCount}
              toggleSidePanel={toggleSidePanel}
              showTasks={showTasks}
              reviewer={reviewer}
            />

            <SessionMainViews
              sessionId={sessionId}
              activeView={activeView}
              isLoopsView={isLoopsView}
              loopWorkspace={creation.loopWorkspace}
              isNewLoopRoute={isNewLoopRoute}
              isNewSessionRoute={isNewSessionRoute}
              isIntegrationRoute={isIntegrationRoute}
              activeIntegration={activeIntegration}
              creatingSession={creation.creatingSession}
              createSessionError={creation.createSessionError}
              onDismissCreateError={creation.dismissCreateError}
              newSessionFormKey={creation.newSessionFormKey}
              builderAllowRepoChoice={creation.builderAllowRepoChoice}
              builderRepoFullName={creation.builderRepoFullName}
              onCreateSession={creation.handleCreateSession}
              builderIsGlobal={creation.builderIsGlobal}
              awaitingSession={awaitingSession}
              session={session}
              messages={messages}
              chatLoading={chatLoading}
              loadMore={loadMore}
              loadingMore={loadingMore}
              hasMore={hasMore}
              activeAgent={activeAgent}
              agentsForChat={agentsForChat}
              onSelectAgent={selectAgent}
              tasks={taskActions.tasks}
              onSelectTask={taskActions.selectTask}
              onShowTasks={() => setSidePanelTab('tasks')}
              systemPrompt={systemPrompt}
              onViewChange={setView}
              isReadonly={isReadonly}
              onModelChange={handleModelChange}
              onAgentConfigChange={handleAgentConfigChangeRequest}
              onAutoPushChange={pushFlow.handleAutoPushChange}
              sessionIsLocalRepo={pushFlow.sessionIsLocalRepo}
              sessionAutoPushOn={pushFlow.sessionAutoPushOn}
              cursorModelPrefs={cursorModelPrefs}
              onCursorModelPrefChange={setCursorModelPref}
              commitsToPush={pushFlow.commitsToPush}
              onPush={pushFlow.handlePush}
              pushing={pushFlow.pushing}
              onPull={pushFlow.handlePull}
              pulling={pushFlow.pulling}
              onDeletePermanently={handleSessionDeletedPermanently}
              onOpenAddBuilder={addBuilder.handleOpenAddBuilder}
              addBuilderOpen={addBuilder.addBuilderOpen}
              addBuilderSaving={addBuilder.addBuilderSaving}
              addBuilderComposerClearNonce={addBuilder.addBuilderComposerClearNonce}
              sessionIssues={sessionIssues}
              sessionIssuesLoading={sessionIssuesLoading}
              onReviewerCleared={handleReviewerCleared}
              selectedDiffCommit={selectedDiffCommit}
              branchCommits={diffPane.branchCommits}
              onDiffCommitChange={handleDiffCommitChange}
              onRefreshBranchCommits={diffPane.refreshBranchCommits}
              onRefreshChangedFiles={diffPane.refreshChangedFiles}
              branchCommitsLoading={diffPane.branchCommitsLoading}
              changedFilesLoading={diffPane.changedFilesLoading}
              sessionDiff={diffPane.sessionDiff}
              sessionDiffLoading={diffPane.sessionDiffLoading}
              sessionDiffError={diffPane.sessionDiffError}
              sessionDiffStale={diffPane.sessionDiffStale}
              sessionDiffHasFetched={diffPane.sessionDiffHasFetched}
              onRefreshSessionDiff={diffPane.refreshSessionDiff}
              sessionDiffFileByFile={diffPane.sessionDiffFileByFile}
              diffFiles={diffPane.diffFiles}
              diffSelectorFile={diffPane.diffSelectorFile}
              onSelectedDiffFileChange={diffPane.setSelectedDiffFile}
              scrollToDiffFile={diffPane.scrollToDiffFile}
              onScrolledToDiffFile={diffPane.clearScrollToDiffFile}
              fileFilters={diffPane.fileFilters}
              onViewTaskLogs={taskActions.handleViewTaskLogs}
              primaryBuilderId={primaryBuilder?.id ?? null}
              onSessionUpdate={setSession}
            />
          </div>

          <SessionSidePanelColumn
            showTasks={showTasks}
            isNewSessionRoute={isNewSessionRoute}
            hideSidePanel={hideSidePanel}
            isSidePanelOpen={isSidePanelOpen}
            sidePanelElRef={sidePanelElRef}
            sidePanelWidth={sidePanelWidth}
            onSidePanelResizeStart={(event) =>
              handleSidePanelResizeStart(event, sidePanelWidth, setSidePanelWidth)
            }
            sessionId={sessionId}
            sidePanelTab={sidePanelTab}
            onSidePanelTabChange={setSidePanelTab}
            session={session}
            isReadonly={isReadonly}
            diffFiles={diffPane.diffFiles}
            changedFilesLoading={diffPane.changedFilesLoading}
            onRefreshChangedFiles={diffPane.refreshChangedFiles}
            onSelectDiffFile={diffPane.handleSelectDiffFile}
            selectedDiffFilePath={selectedDiffFilePath}
            fileFilters={diffPane.fileFilters}
            branchCommits={diffPane.branchCommits}
            branchCommitsLoading={diffPane.branchCommitsLoading}
            onRefreshBranchCommits={diffPane.refreshBranchCommits}
            selectedDiffCommit={selectedDiffCommit}
            diffViewActive={diffPane.diffViewActive}
            onSelectCommit={handleSelectCommitFromSidebar}
            tasks={taskActions.tasks}
            configCommands={taskActions.configCommands}
            onStartTask={taskActions.handleTaskStart}
            onRunCommand={taskActions.handleCommandRun}
            onKill={taskActions.handleTaskKill}
            onDelete={taskActions.handleTaskDelete}
            onRetry={taskActions.handleTaskRetry}
            onViewLogs={taskActions.handleViewTaskLogs}
            onViewBaguetteConfig={handleViewBaguetteConfig}
            rawMessages={rawMessages}
            loadMore={loadMore}
            loadingMore={loadingMore}
            hasMore={hasMore}
            chatOpen={chatViewOpen}
            agentLabelById={agentLabelById}
          />
        </div>

        {addBuilder.addBuilderOpen && gitSession?.id ? (
          <StartSubagentModal
            key={addBuilder.addBuilderModalKey}
            initialPrompt={addBuilder.addBuilderInitialPrompt}
            initialFiles={addBuilder.addBuilderInitialFiles}
            recipes={addBuilder.addBuilderRecipes}
            initialAgentConfigId={
              gitSession.agent_config_id ?? primaryBuilderForChat?.agent_config_id ?? null
            }
            initialModel={primaryBuilderForChat?.model ?? gitSession.model ?? null}
            initialModelParams={
              primaryBuilderForChat?.model_params ?? gitSession.model_params ?? null
            }
            onConfirm={(opts) => addBuilder.confirmAddBuilder(opts)}
            onCancel={addBuilder.closeAddBuilderModal}
            saving={addBuilder.addBuilderSaving}
          />
        ) : null}
        <SessionWorkspaceModals
          pendingAgentConfigId={pendingAgentConfigId}
          session={session}
          configOptions={configOptions}
          switchingAgentSdk={switchingAgentSdk}
          onAgentSdkSwitchConfirm={handleAgentSdkSwitchConfirm}
          onAgentSdkSwitchCancel={handleAgentSdkSwitchCancel}
          pendingTaskConfirm={taskActions.pendingTaskConfirm}
          onTaskConfirmCancel={taskActions.cancelPendingTask}
          onTaskConfirm={taskActions.confirmPendingTask}
          showPushModal={pushFlow.showPushModal}
          repos={repos}
          commitsToPush={pushFlow.commitsToPush}
          pushRequest={pushFlow.pushRequest}
          sessionAutoPushOn={pushFlow.sessionAutoPushOn}
          sessionIsLocalRepo={pushFlow.sessionIsLocalRepo}
          onAutoPushChange={pushFlow.handleAutoPushChange}
          onPushConfirmed={pushFlow.handlePushConfirmed}
          onPushCancel={pushFlow.handlePushCancel}
          activeTaskModal={taskActions.activeTaskModal}
          tasks={taskActions.tasks}
          onTaskKill={taskActions.handleTaskKill}
          onTaskRetry={taskActions.handleTaskRetry}
          onCloseTaskLog={taskActions.closeTaskLog}
          readonly={isReadonly}
          showBaguetteConfigModal={showBaguetteConfigModal}
          onCloseBaguetteConfig={() => setShowBaguetteConfigModal(false)}
        />
      </div>
    </PushApprovalUiProvider>
  );
}
