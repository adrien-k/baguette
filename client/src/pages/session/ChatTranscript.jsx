import { useMemo, useState } from 'react';
import { Spinner } from '../../components/Spinner.jsx';
import {
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  GitCompare,
  GitMerge,
  RotateCcw,
  Terminal,
  Trash2,
} from 'lucide-react';
import ChatMessage from '../../components/ChatMessage.tsx';
import ChatWorkSummary from '../../components/chat/ChatWorkSummary.tsx';
import { activeTurnWorkIndex, buildChatDisplay } from './chatDisplayItems.js';
import {
  collectRunningBashToolsForDock,
  runningBashToolIds,
} from '@baguette/shared/running-tools.js';
import { collectInteractiveToolsForDock } from '@baguette/shared/interactive-tools-dock.js';
import ChatRunningBashDock from '../../components/chat/ChatRunningBashDock.tsx';
import ChatCostSummary from '../../components/chat/ChatCostSummary.tsx';
import ChatSessionPlanLinks from '../../components/chat/ChatSessionPlanLinks.tsx';
import ChatActiveWatches from '../../components/chat/ChatActiveWatches.tsx';
import ChatPushChangesButton from '../../components/chat/ChatPushChangesButton.tsx';
import ChatPullButton from '../../components/chat/ChatPullButton.tsx';
import ChatQuickActionButton, {
  CHAT_ACTION_BUTTON_CLASS,
} from '../../components/chat/ChatQuickActionButton.tsx';
import PrDraftToggleButton, {
  canTogglePrDraftStatus,
} from '../../components/PrDraftToggleButton.jsx';
import PendingInitialPromptMessage from '../../components/chat/PendingInitialPromptMessage.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { shouldShowPendingInitialPrompt } from './pendingInitialPrompt.js';

function SystemPromptEntry({ content }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="border border-line rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 hover:bg-control/40 transition-colors text-left"
      >
        <Terminal className="w-3.5 h-3.5 shrink-0 text-faint" />
        <span className="text-xs font-medium text-faint">System prompt</span>
        <span className="text-faint text-xs truncate flex-1 min-w-0">{content.slice(0, 80)}</span>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-faint shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-faint shrink-0" />
        )}
      </button>
      {expanded && (
        <div className="px-3 pb-3 pt-1 border-t border-line bg-inset/50">
          <pre className="text-faint text-xs font-mono leading-5 whitespace-pre-wrap overflow-auto max-h-96">
            {content}
          </pre>
        </div>
      )}
    </div>
  );
}

export default function ChatTranscript({
  loading,
  loadingMore,
  messages,
  session,
  activeAgent,
  agents,
  tasks,
  systemPrompt,
  readonly,
  isRunning,
  isAwaitingApproval,
  isProvisioning,
  showSessionChatFooterExtras,
  agentDisplayName,
  isOwner,
  canMergeSession,
  localMergeRepo,
  checkingUnpushedForMerge,
  onOpenMerge,
  onViewChange,
  onPull,
  pulling,
  onPush,
  pushing,
  commitsToPush,
  canQuickSend,
  onQuickSend,
  restoring,
  deletingPermanently,
  onRestore,
  onDeletePermanently,
  sessionUsage,
  sessionUsageLoading,
  onSelectAgent,
  onSelectTask,
  topSentinelRef,
  messagesEndRef,
}) {
  const { displayMessages, chatDisplayItems } = useMemo(
    () => buildChatDisplay(messages),
    [messages]
  );
  const pendingInitialPrompt = session?.initial_prompt?.trim() ?? '';
  const showPendingInitialPrompt = useMemo(
    () =>
      shouldShowPendingInitialPrompt({
        session,
        messages: displayMessages,
        activeAgent,
      }),
    [session, displayMessages, activeAgent]
  );
  const activeTurnWorkDisplayIndex = useMemo(
    () => activeTurnWorkIndex(chatDisplayItems),
    [chatDisplayItems]
  );
  const runningBashDock = collectRunningBashToolsForDock(messages, chatDisplayItems, {
    sessionPath: session?.absolute_session_path,
    sessionTurnActive: isRunning,
  });
  const interactiveToolDock = collectInteractiveToolsForDock(displayMessages);
  const toolDockItems = [...runningBashDock, ...interactiveToolDock];
  const pinnedToolDockIds = runningBashToolIds(toolDockItems);
  const canContinueAfterRestart = useMemo(() => {
    const last = messages.at(-1);
    if (last?.type !== 'system' || last?.subtype !== 'status') return false;
    return last.can_continue === true || last.status === 'Server restarted — session was stopped';
  }, [messages]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="lg" label="Loading conversation" />
      </div>
    );
  }

  return (
    <>
      <div ref={topSentinelRef} className="h-px" />
      {loadingMore && (
        <div className="flex justify-center py-2">
          <Spinner size="sm" label="Loading earlier messages" />
        </div>
      )}
      {systemPrompt && <SystemPromptEntry content={systemPrompt} />}
      {showPendingInitialPrompt && <PendingInitialPromptMessage text={pendingInitialPrompt} />}
      {chatDisplayItems.map((item, displayIndex) =>
        item.kind === 'work' ? (
          <ChatWorkSummary
            key={`work-${item.indices[0]}`}
            messages={item.messages}
            indices={item.indices}
            callCount={item.callCount}
            durationMs={item.durationMs}
            displayMessages={displayMessages}
            sessionPath={session.absolute_session_path}
            sessionId={session.id}
            agentName={agentDisplayName}
            pinnedToolDockIds={pinnedToolDockIds}
            agents={agents}
            onSelectAgent={onSelectAgent}
            tasks={tasks}
            onSelectTask={onSelectTask}
            inProgress={isRunning && displayIndex === activeTurnWorkDisplayIndex}
            awaitingApproval={isAwaitingApproval && displayIndex === activeTurnWorkDisplayIndex}
          />
        ) : (
          <ChatMessage
            key={item.index}
            message={item.message}
            isLatestMessage={item.index === displayMessages.length - 1}
            sessionPath={session.absolute_session_path}
            sessionId={session.id}
            agentName={agentDisplayName}
            messageIndex={item.index}
            allMessages={displayMessages}
            pinnedToolDockIds={pinnedToolDockIds}
            agents={agents}
            onSelectAgent={onSelectAgent}
            tasks={tasks}
            onSelectTask={onSelectTask}
            readonly={readonly}
          />
        )
      )}
      {isProvisioning && (
        <div className="flex items-center gap-2 py-2 text-xs text-fg-muted">
          <Spinner size="sm" />
          Setting up worktree…
        </div>
      )}
      {!readonly && canContinueAfterRestart && (
        <div className="flex gap-2 flex-wrap py-2">
          <button
            type="button"
            onClick={() => onQuickSend('continue')}
            disabled={!canQuickSend}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-control hover:bg-control-hover disabled:opacity-50 disabled:cursor-not-allowed border border-strong rounded-lg text-xs text-secondary transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Continue
          </button>
        </div>
      )}
      {session?.archived_at && isOwner && (
        <div className="flex gap-2 flex-wrap py-2">
          <Tooltip content="Recreate the worktree on the same branch and resume this session.">
            <button
              type="button"
              onClick={onRestore}
              disabled={restoring || deletingPermanently}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-control hover:bg-control-hover disabled:opacity-50 border border-strong rounded-lg text-xs text-secondary transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {restoring ? 'Restoring…' : 'Restore'}
            </button>
          </Tooltip>
          <Tooltip content="Remove this session and its chat history. Usage records are kept.">
            <button
              type="button"
              onClick={onDeletePermanently}
              disabled={deletingPermanently || restoring}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-control hover:bg-danger/20 disabled:opacity-50 border border-strong rounded-lg text-xs text-danger transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {deletingPermanently ? 'Deleting…' : 'Delete permanently'}
            </button>
          </Tooltip>
        </div>
      )}
      {!readonly &&
        showSessionChatFooterExtras &&
        !isProvisioning &&
        !isGlobalSession(session) &&
        !isRunning &&
        session?.pr_status !== 'merged' && (
          <div className="flex gap-2 flex-wrap py-2">
            {isOwner && canMergeSession && (
              <ChatQuickActionButton
                icon={GitMerge}
                label="Merge"
                tooltip={
                  localMergeRepo
                    ? 'Merge this session into the base branch.'
                    : 'Merge the pull request into the base branch.'
                }
                onClick={onOpenMerge}
                disabled={checkingUnpushedForMerge}
                className={CHAT_ACTION_BUTTON_CLASS}
              />
            )}
            {onViewChange && (
              <>
                <ChatQuickActionButton
                  icon={ClipboardCheck}
                  label="Review code"
                  tooltip="Open the Issues tab to run a code review."
                  onClick={() => onViewChange('review')}
                  className={CHAT_ACTION_BUTTON_CLASS}
                />
                <ChatQuickActionButton
                  icon={GitCompare}
                  label="Diff"
                  tooltip="View a diff of all changes in this session."
                  onClick={() => onViewChange('diff')}
                  className={CHAT_ACTION_BUTTON_CLASS}
                />
              </>
            )}
            {isOwner && canTogglePrDraftStatus(session) && (
              <PrDraftToggleButton session={session} className={CHAT_ACTION_BUTTON_CLASS} />
            )}
            <ChatPullButton
              session={session}
              readonly={readonly || !isOwner}
              onPull={onPull}
              pulling={pulling}
              className={CHAT_ACTION_BUTTON_CLASS}
            />
            <ChatPushChangesButton
              session={session}
              readonly={readonly || !isOwner}
              onPush={onPush}
              pushing={pushing}
              commitsToPush={commitsToPush}
              className={CHAT_ACTION_BUTTON_CLASS}
            />
          </div>
        )}
      {session && showSessionChatFooterExtras && !isProvisioning && (
        <ChatSessionPlanLinks sessionId={session.id} />
      )}
      {session && activeAgent?.id && !isProvisioning && (
        <ChatActiveWatches observerAgentId={activeAgent.id} currentSessionId={session.id} />
      )}
      {session && showSessionChatFooterExtras && !isRunning && !isProvisioning && (
        <ChatCostSummary usage={sessionUsage} loading={sessionUsageLoading} />
      )}
      {toolDockItems.length > 0 && (
        <ChatRunningBashDock
          items={toolDockItems}
          sessionPath={session?.absolute_session_path}
          sessionId={session?.id}
          agents={agents}
          onSelectAgent={onSelectAgent}
          tasks={tasks}
          onSelectTask={onSelectTask}
        />
      )}
      <div ref={messagesEndRef} />
    </>
  );
}
