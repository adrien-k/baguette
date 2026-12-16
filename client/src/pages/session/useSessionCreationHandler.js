import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ALL_REPOS,
  GLOBAL_SCOPE,
  SHARED_SCOPE,
  isGlobalSession,
} from '@baguette/shared/session-scope.js';
import { sessionsService } from '../../feathers.js';
import { useGetLoops } from '../../hooks/useGetLoops.js';
import { useLoopWorkspace } from '../../hooks/useLoopWorkspace.js';
import { fileToInitialUpload } from '../../utils/fileToContentBlock.js';
import { autoPushEnabledForRepo } from '../../utils/repoDisplayName.js';

/**
 * New-session and loop-workspace creation, including draft reset and navigation.
 */
export function useSessionCreationHandler({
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
}) {
  const loopsQuery = useMemo(() => {
    if (!isLoopsView) return null;
    const isAll = selectedRepo === ALL_REPOS;
    const isGlobal = selectedRepo === GLOBAL_SCOPE;
    const isShared = selectedRepo === SHARED_SCOPE || fromSharedWithMe;
    const scope = { list_scope: listScope };
    if (isAll || isShared) return scope;
    if (isGlobal) return { ...scope, is_global: true };
    if (selectedRepo) return { ...scope, repo_full_name: selectedRepo };
    return null;
  }, [isLoopsView, selectedRepo, listScope, fromSharedWithMe]);
  const { loops, loaded: loopsLoaded, reload: reloadLoops } = useGetLoops(loopsQuery);
  const loopWorkspace = useLoopWorkspace({
    routeLoopId: isLoopsView ? routeLoopId : undefined,
    isNewLoopRoute: isLoopsView && isNewLoopRoute,
    loops,
  });

  const [creatingSession, setCreatingSession] = useState(false);
  const [createSessionError, setCreateSessionError] = useState(null);
  const [newSessionFormKey, setNewSessionFormKey] = useState(0);

  useEffect(() => {
    setCreateSessionError(null);
  }, [routeSessionId]);

  let builderIsGlobal;
  if (isNewSessionRoute) {
    builderIsGlobal =
      pathname === '/global' || (!fromAllSessions && !fromSharedWithMe && isGlobalSessionsRoute);
  } else if (fromAllSessions || fromSharedWithMe) {
    builderIsGlobal = false;
  } else {
    builderIsGlobal = isGlobalSession(session);
  }
  let builderRepoFullName = null;
  if (isNewSessionRoute) {
    if (!fromAllSessions && !fromSharedWithMe && repoId) {
      builderRepoFullName = repos.find((r) => String(r.id) === String(repoId))?.full_name ?? null;
    }
  } else if (!fromAllSessions && !fromSharedWithMe && !isGlobalSession(session)) {
    builderRepoFullName = session?.repo_full_name;
  }
  const builderAllowRepoChoice = fromAllSessions || fromSharedWithMe;

  const handleCreateSession = async ({
    isGlobal,
    repoFullName,
    branch,
    initialPrompt,
    files,
    model,
    modelParams,
    createNewBranch,
    branchName,
    autoPush,
    usageLimitAction,
    usageLimit,
    plugins,
    autoLoadSkills,
    mcpServers,
    agentConfigId,
    isShared,
  }) => {
    const params = isGlobal
      ? {
          is_global: true,
          initial_prompt: initialPrompt,
        }
      : {
          repo_full_name: repoFullName,
          base_branch: branch,
          initial_prompt: initialPrompt,
          create_new_branch: createNewBranch ?? true,
          auto_push: autoPushEnabledForRepo(
            repoFullName,
            autoPush,
            repos.find((r) => r.full_name === repoFullName)
          ),
        };
    if (usageLimitAction) params.usage_limit_action = usageLimitAction;
    if (usageLimit != null) params.usage_limit = usageLimit;
    if (agentConfigId) params.agent_config_id = agentConfigId;
    if (model) params.model = model;
    if (modelParams) params.model_params = modelParams;
    if (!isGlobal && branchName) params.branch_name = branchName;
    if (plugins?.length) params.plugins = plugins;
    if (autoLoadSkills?.length) params.auto_load_skills = autoLoadSkills;
    if (mcpServers && typeof mcpServers === 'object') params.mcp_servers = mcpServers;
    if (isShared) params.is_shared = true;
    if (files?.length) {
      try {
        params.initial_files = await Promise.all(files.map(fileToInitialUpload));
      } catch (err) {
        setCreateSessionError(err?.message ?? 'Failed to read attached files');
        return false;
      }
    }
    setCreatingSession(true);
    setCreateSessionError(null);
    try {
      const created = await sessionsService.create(params);
      setNewSessionFormKey((k) => k + 1);
      navigate(sessionUrl(created.id));
      return true;
    } catch (err) {
      setCreateSessionError(err?.message ?? 'Failed to create session');
      return false;
    } finally {
      setCreatingSession(false);
    }
  };

  const openNewSession = useCallback(() => {
    setCreateSessionError(null);
    navigate(sessionNewUrl());
  }, [navigate, sessionNewUrl]);

  const openNewLoop = useCallback(() => {
    navigate(loopNewUrl());
  }, [navigate, loopNewUrl]);

  return {
    loops,
    loopsLoaded,
    reloadLoops,
    loopWorkspace,
    creatingSession,
    createSessionError,
    dismissCreateError: () => setCreateSessionError(null),
    newSessionFormKey,
    builderIsGlobal,
    builderRepoFullName,
    builderAllowRepoChoice,
    handleCreateSession,
    openNewSession,
    openNewLoop,
  };
}
