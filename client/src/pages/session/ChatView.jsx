import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStickToBottomScroll } from '../../hooks/useStickToBottomScroll.js';
import toast from 'react-hot-toast';
import { messagesService, sessionsService } from '../../feathers.js';
import { toastFeathersError } from '../../utils/toastError.jsx';
import { mergeFailureToastLabel } from '../../utils/mergeSessionErrors.js';
import { isLocalRepo } from '../../utils/repoDisplayName.js';
import ChatMessagesViewport from '../../components/ChatMessagesViewport.jsx';
import MergeConfirmModal from '../../components/MergeConfirmModal.jsx';
import { useMergePrEntry } from '../../hooks/useMergePrEntry.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { isSessionOwner } from '@baguette/shared/session-sharing.js';
import { useSessionUsage } from '../../hooks/useSessionUsage.js';
import { builderMessageCreateFields } from '../../utils/messageCreateFields.js';
import {
  isAgentAwaitingUser,
  isAgentTurnActive,
  isSubagentBuilder,
  showSessionChatFooterExtrasForAgent,
} from '../../utils/sessionAgents.js';
import { formatAgentUsageCostLabel, usageCostByAgentId } from '../../utils/usageSeries.js';
import ChatComposerBar from './ChatComposerBar.jsx';
import ChatTranscript from './ChatTranscript.jsx';
import { buildChatDisplay } from './chatDisplayItems.js';
import { chatAgentDisplayName } from './chatAgentLabel.js';

export default function ChatView({
  messages,
  loading,
  loadMore,
  loadingMore,
  hasMore,
  session,
  activeAgent,
  agents = [],
  onSelectAgent,
  tasks = [],
  onSelectTask,
  onShowTasks,
  systemPrompt,
  onViewChange,
  readonly,
  onModelChange,
  onAutoPushChange,
  autoPushDisabled = false,
  autoPush: autoPushProp,
  onAgentConfigChange,
  cursorModelPrefs,
  onCursorModelPrefChange,
  commitsToPush = 0,
  onPush,
  pushing = false,
  onPull,
  pulling = false,
  onDeletePermanently,
  onOpenAddBuilder,
  addBuilderOpen = false,
  addBuilderSaving = false,
  addBuilderComposerClearNonce = 0,
}) {
  const { currentUser } = useCurrentUser();
  const isOwner = isSessionOwner(session, currentUser);
  const localMergeRepo = Boolean(session?.repo_full_name && isLocalRepo(session.repo_full_name));
  const canMergeSession =
    session?.pr_status !== 'merged' &&
    (localMergeRepo ? !!session?.base_branch : !!session?.pr_number);
  const {
    checkingUnpushed: checkingUnpushedForMerge,
    showMergeModal,
    setShowMergeModal,
    unpushedCount: mergeUnpushedCount,
    openMergeFlow,
  } = useMergePrEntry(session);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [deletingPermanently, setDeletingPermanently] = useState(false);
  const agentSource = activeAgent ?? session;
  const isRunning = isAgentTurnActive(activeAgent?.status);
  const isAwaitingApproval = isAgentAwaitingUser(activeAgent?.status);
  const isProvisioning = session?.status === 'provisioning';
  const activeSubagent = isSubagentBuilder(activeAgent);
  const showMessageComposer = !activeSubagent;
  const showSessionChatFooterExtras = showSessionChatFooterExtrasForAgent(activeAgent);
  const { usage: sessionUsage, loading: sessionUsageLoading } = useSessionUsage(session?.id);
  const costByAgentId = useMemo(
    () => usageCostByAgentId(sessionUsage?.by_agent),
    [sessionUsage?.by_agent]
  );
  const agentUsageCostLabel = useCallback(
    (agent) => {
      if (!agent?.id) return null;
      return formatAgentUsageCostLabel({ agentCost: costByAgentId.get(agent.id) ?? 0 });
    },
    [costByAgentId]
  );
  const activeAgentCostLabel = activeAgent ? agentUsageCostLabel(activeAgent) : null;
  const canQuickSend = Boolean(session?.id && activeAgent?.id);
  const runningAgentCount = useMemo(
    () => agents.filter((a) => isAgentTurnActive(a.status)).length,
    [agents]
  );
  const agentDisplayName = chatAgentDisplayName(activeAgent, agentSource);
  const chatDisplayLength = useMemo(
    () => buildChatDisplay(messages).chatDisplayItems.length,
    [messages]
  );

  const handleQuickSend = async (text) => {
    if (!canQuickSend) return;
    try {
      await messagesService.create({
        session_id: session.id,
        type: 'user',
        message_json: JSON.stringify({ type: 'user', message: { role: 'user', content: text } }),
        ...builderMessageCreateFields(session, { agent: activeAgent }),
      });
    } catch (err) {
      toastFeathersError('Failed to send message', err);
    }
  };

  const handleRestore = async () => {
    if (!session?.id || restoring) return;
    setRestoring(true);
    try {
      await sessionsService.restore(session.id);
    } catch (err) {
      toastFeathersError('Failed to restore session', err);
    } finally {
      setRestoring(false);
    }
  };

  const handleDeletePermanently = async () => {
    if (!session?.id || deletingPermanently) return;
    const confirmed = window.confirm(
      'Permanently delete this session? Usage history will be kept. This cannot be undone.'
    );
    if (!confirmed) return;
    setDeletingPermanently(true);
    try {
      await sessionsService.remove(session.id);
      onDeletePermanently?.();
    } catch (err) {
      toastFeathersError('Failed to delete session permanently', err);
    } finally {
      setDeletingPermanently(false);
    }
  };

  const handleMerge = async ({ archive = false } = {}) => {
    if (!session?.id) return;
    setMerging(true);
    setMergeError(null);
    try {
      await sessionsService.merge({ id: session.id, archive });
      setShowMergeModal(false);
      if (localMergeRepo) {
        toast.success(archive ? 'Merged into base; archiving session' : 'Merged into base branch');
      } else {
        toast.success(archive ? 'PR merged; archiving session' : 'PR merged successfully');
      }
    } catch (err) {
      toastFeathersError(mergeFailureToastLabel(err, { localMerge: localMergeRepo }), err);
      setMergeError(err.message || mergeFailureToastLabel(err, { localMerge: localMergeRepo }));
    } finally {
      setMerging(false);
    }
  };

  const topSentinelRef = useRef(null);
  const messagesEndRef = useRef(null);
  const [searchParams] = useSearchParams();
  const originMessageId = searchParams.get('message');
  const jumpedOriginMessageRef = useRef(null);
  const { scrollContainerRef, prepareLoadMore, isAtBottomRef } = useStickToBottomScroll({
    resetKey: session?.id,
    contentLength: chatDisplayLength,
    loading,
    skipInitialPin: Boolean(originMessageId),
  });

  useEffect(() => {
    if (!originMessageId) {
      jumpedOriginMessageRef.current = null;
      return;
    }
    if (jumpedOriginMessageRef.current === originMessageId) return;
    if (loading) return;
    const el = document.getElementById(`session-message-${originMessageId}`);
    if (!el) {
      if (hasMore && !loadingMore) {
        prepareLoadMore();
        loadMore();
      }
      return;
    }
    isAtBottomRef.current = false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    jumpedOriginMessageRef.current = originMessageId;
  }, [
    originMessageId,
    loading,
    loadingMore,
    hasMore,
    messages,
    isAtBottomRef,
    loadMore,
    prepareLoadMore,
  ]);

  const handleLoadMore = useCallback(() => {
    if (!hasMore || loadingMore) return;
    prepareLoadMore();
    loadMore();
  }, [hasMore, loadMore, loadingMore, prepareLoadMore]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !topSentinelRef.current || !hasMore) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) handleLoadMore();
      },
      { root: container, threshold: 0 }
    );
    observer.observe(topSentinelRef.current);
    return () => observer.disconnect();
  }, [handleLoadMore, hasMore, scrollContainerRef]);

  const fixConflictsLocally = () => {
    setShowMergeModal(false);
    setMergeError(null);
    handleQuickSend(
      'Merge the session branch into the base branch locally. If there are merge conflicts, resolve them in the worktree.'
    );
  };

  const fixConflictsOnRemote = () => {
    setShowMergeModal(false);
    setMergeError(null);
    handleQuickSend(
      'Please run GitPull to sync with the latest changes from the remote branch. Merge the base branch. If there are any merge conflicts, resolve them.'
    );
  };

  return (
    <>
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <ChatMessagesViewport showBottomFade={!readonly} scrollRef={scrollContainerRef}>
          <ChatTranscript
            loading={loading}
            loadingMore={loadingMore}
            messages={messages}
            session={session}
            activeAgent={activeAgent}
            agents={agents}
            tasks={tasks}
            systemPrompt={systemPrompt}
            readonly={readonly}
            isRunning={isRunning}
            isAwaitingApproval={isAwaitingApproval}
            isProvisioning={isProvisioning}
            showSessionChatFooterExtras={showSessionChatFooterExtras}
            agentDisplayName={agentDisplayName}
            isOwner={isOwner}
            canMergeSession={canMergeSession}
            localMergeRepo={localMergeRepo}
            checkingUnpushedForMerge={checkingUnpushedForMerge}
            onOpenMerge={openMergeFlow}
            onViewChange={onViewChange}
            onPull={onPull}
            pulling={pulling}
            onPush={onPush}
            pushing={pushing}
            commitsToPush={commitsToPush}
            canQuickSend={canQuickSend}
            onQuickSend={handleQuickSend}
            restoring={restoring}
            deletingPermanently={deletingPermanently}
            onRestore={handleRestore}
            onDeletePermanently={handleDeletePermanently}
            sessionUsage={sessionUsage}
            sessionUsageLoading={sessionUsageLoading}
            onSelectAgent={onSelectAgent}
            onSelectTask={onSelectTask}
            topSentinelRef={topSentinelRef}
            messagesEndRef={messagesEndRef}
          />
        </ChatMessagesViewport>
        <ChatComposerBar
          session={session}
          activeAgent={activeAgent}
          agents={agents}
          readonly={readonly}
          onSelectAgent={onSelectAgent}
          onShowTasks={onShowTasks}
          onModelChange={onModelChange}
          onAutoPushChange={onAutoPushChange}
          onAgentConfigChange={onAgentConfigChange}
          autoPushDisabled={autoPushDisabled}
          autoPush={autoPushProp}
          cursorModelPrefs={cursorModelPrefs}
          onCursorModelPrefChange={onCursorModelPrefChange}
          onOpenAddBuilder={onOpenAddBuilder}
          addBuilderOpen={addBuilderOpen}
          addBuilderSaving={addBuilderSaving}
          addBuilderComposerClearNonce={addBuilderComposerClearNonce}
          isOwner={isOwner}
          showMessageComposer={showMessageComposer}
          activeSubagent={activeSubagent}
          isRunning={isRunning}
          isProvisioning={isProvisioning}
          agentDisplayName={agentDisplayName}
          runningAgentCount={runningAgentCount}
          agentUsageCostLabel={agentUsageCostLabel}
          activeAgentCostLabel={activeAgentCostLabel}
        />
      </div>
      {showMergeModal && (
        <MergeConfirmModal
          prNumber={session?.pr_number}
          baseBranch={session?.base_branch}
          localMerge={localMergeRepo}
          commitsToPush={mergeUnpushedCount}
          onConfirm={handleMerge}
          onCancel={() => {
            setShowMergeModal(false);
            setMergeError(null);
          }}
          loading={merging}
          error={mergeError}
          onFixConflicts={localMergeRepo ? fixConflictsLocally : fixConflictsOnRemote}
        />
      )}
    </>
  );
}
