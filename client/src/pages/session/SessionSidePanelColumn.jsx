import SessionSidePanel from './SessionSidePanel.jsx';
import { isGlobalSession } from '@baguette/shared/session-scope.js';

/** Mobile drawer and desktop column for tasks, files, commits, and logs. */
export default function SessionSidePanelColumn({
  showTasks,
  isNewSessionRoute,
  hideSidePanel,
  isSidePanelOpen,
  sidePanelElRef,
  sidePanelWidth,
  onSidePanelResizeStart,
  sessionId,
  sidePanelTab,
  onSidePanelTabChange,
  session,
  isReadonly,
  diffFiles,
  changedFilesLoading,
  onRefreshChangedFiles,
  onSelectDiffFile,
  selectedDiffFilePath,
  fileFilters,
  branchCommits,
  branchCommitsLoading,
  onRefreshBranchCommits,
  selectedDiffCommit,
  diffViewActive,
  onSelectCommit,
  tasks,
  configCommands,
  onStartTask,
  onRunCommand,
  onKill,
  onDelete,
  onRetry,
  onViewLogs,
  onViewBaguetteConfig,
  rawMessages,
  loadMore,
  loadingMore,
  hasMore,
  chatOpen,
  agentLabelById,
}) {
  return (
    <>
      {showTasks && !isNewSessionRoute && (
        <div
          className="md:hidden fixed inset-0 z-30 bg-black/50"
          onClick={hideSidePanel}
          aria-hidden="true"
        />
      )}
      {isSidePanelOpen && (
        <div
          ref={sidePanelElRef}
          className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-line bg-nav fixed inset-y-0 right-0 z-40 w-[85vw] max-w-sm md:relative md:inset-auto md:z-auto md:w-[var(--side-panel-w)] md:max-w-[min(85vw,100%)]"
          style={{ '--side-panel-w': `${sidePanelWidth}px` }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize side panel"
            onPointerDown={onSidePanelResizeStart}
            className="hidden md:block absolute left-0 top-0 bottom-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize touch-none hover:bg-brand/50 active:bg-brand/70"
          />
          <SessionSidePanel
            key={sessionId}
            sidePanelTab={sidePanelTab}
            onSidePanelTabChange={onSidePanelTabChange}
            onClose={hideSidePanel}
            session={session}
            isGlobal={isGlobalSession(session)}
            readonly={isReadonly}
            sidePanelOpen={isSidePanelOpen}
            diffFiles={diffFiles}
            changedFilesLoading={changedFilesLoading}
            onRefreshChangedFiles={onRefreshChangedFiles}
            onSelectDiffFile={onSelectDiffFile}
            selectedDiffFilePath={selectedDiffFilePath}
            fileFilters={fileFilters}
            branchCommits={branchCommits}
            branchCommitsLoading={branchCommitsLoading}
            onRefreshBranchCommits={onRefreshBranchCommits}
            selectedDiffCommit={selectedDiffCommit}
            diffViewActive={diffViewActive}
            onSelectCommit={onSelectCommit}
            tasks={tasks}
            configCommands={configCommands}
            onStartTask={onStartTask}
            onRunCommand={onRunCommand}
            onKill={onKill}
            onDelete={onDelete}
            onRetry={onRetry}
            onViewLogs={onViewLogs}
            onViewBaguetteConfig={onViewBaguetteConfig}
            showBaguetteConfigLink={!isGlobalSession(session)}
            rawMessages={rawMessages}
            loadMore={loadMore}
            loadingMore={loadingMore}
            hasMore={hasMore}
            chatOpen={chatOpen}
            agentLabelById={agentLabelById}
            sessionId={sessionId}
          />
        </div>
      )}
    </>
  );
}
