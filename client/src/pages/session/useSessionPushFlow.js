import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { sessionsService } from '../../feathers.js';
import { useSessionCommitsToPush } from '../../hooks/useSessionCommitsToPush.js';
import { useSessionPushInProgress } from '../../hooks/useSessionPushInProgress.js';
import { toastError } from '../../utils/toastError.jsx';
import { isLocalRepo } from '../../utils/repoDisplayName.js';

function recordPushCanceled(sessionId, requestId) {
  sessionsService
    .recordGitPushApprovalOutcome({
      id: sessionId,
      request_id: requestId,
      outcome: 'canceled',
    })
    .catch((err) => toastError('Failed to record push cancellation', err));
}

/**
 * Push modal, manual push/pull, and PR display for the open session.
 * `push:start` / `push:complete` (including auto-push failure toasts) are subscribed
 * via `useSessionPushInProgress`. `push:request` is handled here. Payload field names
 * are snake_case, matching the server event.
 */
export function useSessionPushFlow({
  session,
  sessionId,
  gitSession,
  repos,
  routeSessionId,
  isNewSessionRoute,
  sessionFromHook,
}) {
  const { commitsToPush, refreshCommitsToPush } = useSessionCommitsToPush(gitSession);
  const { pushing, beginLocalPush, endLocalPush } = useSessionPushInProgress(gitSession?.id);
  const [pulling, setPulling] = useState(false);
  const [showPushModal, setShowPushModal] = useState(false);
  const [pushRequest, setPushRequest] = useState(null);
  const [prInfo, setPrInfo] = useState(null);

  const linkedSessionRepo =
    session?.repo_id != null || session?.repo_full_name
      ? repos.find(
          (r) =>
            (session.repo_id != null && r.id === session.repo_id) ||
            r.full_name === session.repo_full_name
        )
      : null;
  const sessionIsLocalRepo = Boolean(
    session?.repo_full_name && isLocalRepo(linkedSessionRepo ?? session.repo_full_name)
  );
  const sessionAutoPushOn = sessionIsLocalRepo ? false : !!session?.auto_push;

  useEffect(() => {
    setShowPushModal(false);
    setPushRequest(null);
  }, [routeSessionId]);

  useEffect(() => {
    if (isNewSessionRoute) {
      setPrInfo(null);
      return;
    }
    if (!sessionFromHook) return;
    if (sessionFromHook.pr_url) {
      setPrInfo({ url: sessionFromHook.pr_url, number: sessionFromHook.pr_number });
      return;
    }
    setPrInfo(null);
  }, [sessionFromHook, isNewSessionRoute]);

  const applyPushRequest = useCallback(
    (payload) => {
      const sid = payload.session_id;
      if (sid != null && sessionId != null && String(sid) !== String(sessionId)) return;
      const requestId = payload.request_id ?? null;
      const nextRequest = {
        branch: payload.branch,
        source_branch: payload.source_branch || '',
        force_mode: payload.force_mode || null,
        reason: payload.reason ?? null,
        auto_push_off: payload.auto_push_off === true,
        agent_request: payload.agent_request !== false,
        request_id: requestId,
        create_new_pull_request: payload.create_new_pull_request === true,
      };
      setPushRequest((prev) => {
        if (prev?.agent_request && prev.request_id && prev.request_id !== requestId && sessionId) {
          recordPushCanceled(sessionId, prev.request_id);
          sessionsService.emit('push:approval-cancelled', {
            session_id: sessionId,
            request_id: prev.request_id,
          });
        }
        return nextRequest;
      });
      setShowPushModal(true);
    },
    [sessionId]
  );

  useEffect(() => {
    const onPushRequest = (payload) => applyPushRequest(payload);
    sessionsService.on('push:request', onPushRequest);
    return () => sessionsService.off('push:request', onPushRequest);
  }, [applyPushRequest]);

  const handleAutoPushChange = (enabled) => {
    if (!session?.id || sessionIsLocalRepo) return;
    sessionsService
      .patch(session.id, { auto_push: enabled })
      .catch((err) => toastError('Failed to update auto-push setting', err));
  };

  const handlePush = () => {
    if (!session?.id || pushing) return;
    setPushRequest(null);
    setShowPushModal(true);
  };

  const handlePull = async () => {
    if (!session?.id || pulling) return;
    setPulling(true);
    try {
      const result = await sessionsService.pull({ id: session.id });
      await refreshCommitsToPush();
      const skipped = result?.message?.includes('skipping');
      toast.success(skipped ? result.message : 'Pulled successfully');
    } catch (err) {
      if (err.data?.conflict) {
        toastError('Pull failed due to merge conflicts — resolve them in the worktree', err);
      } else {
        toastError('Pull failed', err);
      }
    } finally {
      setPulling(false);
    }
  };

  const handlePushConfirmed = async ({
    force_mode: forceMode,
    branch,
    sourceBranch,
    createPr,
    syncPr,
    createNewPullRequest,
  } = {}) => {
    if (!session?.id || pushing) return;
    const approvalRequestId = pushRequest?.request_id ?? null;
    setShowPushModal(false);
    setPushRequest(null);
    beginLocalPush();
    try {
      await sessionsService.push({
        id: session.id,
        force_mode: forceMode,
        branch,
        ...(sourceBranch ? { source_branch: sourceBranch } : {}),
        createPr,
        ...(syncPr === false ? { syncPr: false } : {}),
        ...(createNewPullRequest ? { createNewPullRequest: true } : {}),
        ...(approvalRequestId ? { request_id: approvalRequestId } : {}),
      });
      await refreshCommitsToPush();
      toast.success('Pushed successfully');
    } catch (err) {
      if (err.data?.conflict) {
        toastError('Push failed — use Git Sync to resolve conflicts first', err);
      } else if (err.data?.merged_pr) {
        toastError(
          'Push blocked — enable “Create new pull request” in the push dialog or ask the agent to use GitPush with create_new_pull_request',
          err
        );
      } else {
        toastError('Push failed', err);
      }
    } finally {
      endLocalPush();
    }
  };

  const handlePushCancel = () => {
    if (pushRequest?.agent_request && session?.id) {
      const cancelPayload = {
        session_id: session.id,
        ...(pushRequest.request_id ? { request_id: pushRequest.request_id } : {}),
      };
      if (pushRequest.request_id) {
        recordPushCanceled(session.id, pushRequest.request_id);
      }
      sessionsService.emit('push:approval-cancelled', cancelPayload);
    }
    setShowPushModal(false);
    setPushRequest(null);
  };

  return {
    pushing,
    pulling,
    commitsToPush,
    showPushModal,
    pushRequest,
    applyPushRequest,
    sessionIsLocalRepo,
    sessionAutoPushOn,
    handleAutoPushChange,
    handlePush,
    handlePull,
    handlePushConfirmed,
    handlePushCancel,
    prInfo,
  };
}
