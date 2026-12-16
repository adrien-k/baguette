import { Loader2 } from 'lucide-react';
import ErrorBoundary from '../../components/ErrorBoundary.jsx';
import ChatView from './ChatView.jsx';
import DetailsView from './DetailsView.jsx';
import DiffView from './DiffView.jsx';
import IntegrationLandingBody from './IntegrationLandingBody.jsx';
import LoopWorkspaceBody from './LoopWorkspaceBody.jsx';
import PlanView from './PlanView.jsx';
import PreviewView from './PreviewView.jsx';
import ReviewView from './ReviewView.jsx';
import SessionCreateBody from './SessionCreateBody.jsx';
import SessionFilesView from './SessionFilesView.jsx';

/** Main column body: loop workspace, create form, or the active session view. */
export default function SessionMainViews({
  sessionId,
  activeView,
  isLoopsView,
  loopWorkspace,
  isNewLoopRoute,
  isNewSessionRoute,
  isIntegrationRoute,
  activeIntegration,
  creatingSession,
  createSessionError,
  onDismissCreateError,
  newSessionFormKey,
  builderAllowRepoChoice,
  builderRepoFullName,
  onCreateSession,
  builderIsGlobal,
  awaitingSession,
  session,
  messages,
  chatLoading,
  loadMore,
  loadingMore,
  hasMore,
  activeAgent,
  agentsForChat,
  onSelectAgent,
  tasks,
  onSelectTask,
  onShowTasks,
  systemPrompt,
  onViewChange,
  isReadonly,
  onModelChange,
  onAgentConfigChange,
  onAutoPushChange,
  sessionIsLocalRepo,
  sessionAutoPushOn,
  cursorModelPrefs,
  onCursorModelPrefChange,
  commitsToPush,
  onPush,
  pushing,
  onPull,
  pulling,
  onDeletePermanently,
  onOpenAddBuilder,
  addBuilderOpen,
  addBuilderSaving,
  addBuilderComposerClearNonce,
  sessionIssues,
  sessionIssuesLoading,
  onReviewerCleared,
  selectedDiffCommit,
  branchCommits,
  onDiffCommitChange,
  onRefreshBranchCommits,
  onRefreshChangedFiles,
  branchCommitsLoading,
  changedFilesLoading,
  sessionDiff,
  sessionDiffLoading,
  sessionDiffError,
  sessionDiffStale,
  sessionDiffHasFetched,
  onRefreshSessionDiff,
  sessionDiffFileByFile,
  diffFiles,
  diffSelectorFile,
  onSelectedDiffFileChange,
  scrollToDiffFile,
  onScrolledToDiffFile,
  fileFilters,
  onViewTaskLogs,
  primaryBuilderId,
  onSessionUpdate,
}) {
  const sessionViewOpen = !isLoopsView && !isNewSessionRoute && !awaitingSession && session;
  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <ErrorBoundary
        compact
        resetKey={`${sessionId ?? 'new'}:${activeView}`}
        title="This view hit an unexpected error"
      >
        {isLoopsView && (
          <LoopWorkspaceBody
            workspaceOpen={loopWorkspace.workspaceOpen}
            loopLoading={loopWorkspace.loopLoading}
            loopLoadFailed={loopWorkspace.loopLoadFailed}
            onRetryLoadLoop={loopWorkspace.retryLoadLoop}
            isNewLoopRoute={isNewLoopRoute}
            activeTab={loopWorkspace.activeTab}
            loop={loopWorkspace.loop}
            editingLoop={loopWorkspace.editingLoop}
            saving={loopWorkspace.saving}
            builderIsGlobal={loopWorkspace.builderIsGlobal}
            builderRepoFullName={loopWorkspace.builderRepoFullName}
            builderAllowRepoChoice={loopWorkspace.builderAllowRepoChoice}
            onCreateLoop={loopWorkspace.handleCreateLoop}
            onUpdateLoop={loopWorkspace.handleUpdateLoop}
            onCancelLoopEdit={loopWorkspace.handleCancelLoopEdit}
            onDeleteLoop={() => loopWorkspace.handleDeleteLoop()}
            runSessions={loopWorkspace.runSessions}
            runsLoading={loopWorkspace.runsLoading}
            runsLoaded={loopWorkspace.runsLoaded}
            onRunLoop={loopWorkspace.handleRunLoop}
            runningLoop={loopWorkspace.runningLoop}
          />
        )}
        {!isLoopsView && isNewSessionRoute && isIntegrationRoute && (
          <IntegrationLandingBody integration={activeIntegration} />
        )}
        {!isLoopsView && isNewSessionRoute && !isIntegrationRoute && (
          <SessionCreateBody
            creatingSession={creatingSession}
            createSessionError={createSessionError}
            onDismissCreateError={onDismissCreateError}
            newSessionFormKey={newSessionFormKey}
            builderAllowRepoChoice={builderAllowRepoChoice}
            builderRepoFullName={builderRepoFullName}
            onSubmit={onCreateSession}
            loading={creatingSession}
            isGlobal={builderIsGlobal}
          />
        )}
        {!isLoopsView && awaitingSession && (
          <div className="flex flex-1 min-h-0 items-center justify-center bg-page">
            <Loader2 className="w-8 h-8 animate-spin text-accent" aria-label="Loading session" />
          </div>
        )}
        {sessionViewOpen && activeView === 'chat' && (
          <ChatView
            key={session.id}
            messages={messages}
            loading={chatLoading}
            loadMore={loadMore}
            loadingMore={loadingMore}
            hasMore={hasMore}
            session={session}
            activeAgent={activeAgent}
            agents={agentsForChat}
            onSelectAgent={onSelectAgent}
            tasks={tasks}
            onSelectTask={onSelectTask}
            onShowTasks={onShowTasks}
            systemPrompt={systemPrompt}
            onViewChange={onViewChange}
            readonly={isReadonly}
            onModelChange={onModelChange}
            onAgentConfigChange={onAgentConfigChange}
            onAutoPushChange={onAutoPushChange}
            autoPushDisabled={sessionIsLocalRepo}
            autoPush={sessionAutoPushOn}
            cursorModelPrefs={cursorModelPrefs}
            onCursorModelPrefChange={onCursorModelPrefChange}
            commitsToPush={commitsToPush}
            onPush={onPush}
            pushing={pushing}
            onPull={onPull}
            pulling={pulling}
            onDeletePermanently={onDeletePermanently}
            onOpenAddBuilder={onOpenAddBuilder}
            addBuilderOpen={addBuilderOpen}
            addBuilderSaving={addBuilderSaving}
            addBuilderComposerClearNonce={addBuilderComposerClearNonce}
          />
        )}
        {sessionViewOpen && activeView === 'review' && (
          <ReviewView
            key={session.id}
            session={session}
            readonly={isReadonly}
            issues={sessionIssues}
            issuesLoading={sessionIssuesLoading}
            onOpenReviewerChat={onSelectAgent}
            onReviewerCleared={onReviewerCleared}
          />
        )}
        {sessionViewOpen && activeView === 'diff' && (
          <DiffView
            key={session.id}
            session={session}
            selectedCommit={selectedDiffCommit}
            commits={branchCommits}
            onSelectedCommitChange={onDiffCommitChange}
            onRefreshCommits={onRefreshBranchCommits}
            onRefreshChangedFiles={onRefreshChangedFiles}
            commitsLoading={branchCommitsLoading}
            changedFilesLoading={changedFilesLoading}
            diff={sessionDiff}
            diffLoading={sessionDiffLoading}
            diffError={sessionDiffError}
            diffStale={sessionDiffStale}
            diffHasFetched={sessionDiffHasFetched}
            onRefreshDiff={onRefreshSessionDiff}
            fileByFile={sessionDiffFileByFile}
            changedFiles={diffFiles ?? []}
            selectedFile={diffSelectorFile}
            onSelectedFileChange={onSelectedDiffFileChange}
            scrollToFile={scrollToDiffFile}
            onScrolledToFile={onScrolledToDiffFile}
            readonly={isReadonly}
            onModelChange={onModelChange}
            onAgentConfigChange={onAgentConfigChange}
            cursorModelPrefs={cursorModelPrefs}
            onCursorModelPrefChange={onCursorModelPrefChange}
            fileFilters={fileFilters}
          />
        )}
        {sessionViewOpen && activeView === 'preview' && (
          <PreviewView
            key={session.id}
            session={session}
            readonly={isReadonly}
            onViewLogs={onViewTaskLogs}
          />
        )}
        {sessionViewOpen && activeView === 'plan' && (
          <PlanView
            key={session.id}
            session={session}
            readonly={isReadonly}
            runPlanAgentId={primaryBuilderId}
          />
        )}
        {sessionViewOpen && activeView === 'files' && (
          <SessionFilesView key={session.id} session={session} readonly={isReadonly} />
        )}
        {sessionViewOpen && activeView === 'details' && (
          <DetailsView
            key={session.id}
            session={session}
            readonly={isReadonly}
            onSessionUpdate={onSessionUpdate}
          />
        )}
      </ErrorBoundary>
    </div>
  );
}
