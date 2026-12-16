import { useState, useEffect, useRef } from 'react';
import { agentConfigsService } from '../feathers.js';
import { useCurrentUser } from '../context/CurrentUserContext.jsx';
import { localStateFromConfigDefault } from '../utils/agentConfigDefaultModel.js';
import { useAgentConfigs } from '../hooks/useAgentConfigs.js';
import { useSdkMetas } from '../hooks/useSdkMetas.js';
import { useAgentConfigModels } from '../hooks/useAgentConfigModels.js';
import { toastError } from '../utils/toastError.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useGetBranches } from '../hooks/useGetBranches.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { useCursorModelPrefs } from '../hooks/useAgentPreferences.js';
import { defaultModelForSdk, paramsJsonForModelChange } from '../utils/models.js';
import {
  DEFAULT_USAGE_LIMIT_ACTION,
  parseUsageLimit,
  usageLimitInputText,
} from '../utils/usageLimitActions.jsx';
import { isSessionOwner } from '@baguette/shared/session-sharing.js';
import {
  isScheduleComplete,
  loopScheduleHydrationKey,
  scheduleFromLoop,
} from '../utils/loopSchedule.js';
import { useBuilderFormDraft } from './builder-form/useBuilderFormDraft.js';
import { useBuilderFormCatalogs } from './builder-form/useBuilderFormCatalogs.js';
import BuilderAdvancedOptions from './builder-form/BuilderAdvancedOptions.jsx';
import BuilderFormHeader from './builder-form/BuilderFormHeader.jsx';
import LoopFormControls from './builder-form/LoopFormControls.jsx';
import BuilderPromptComposer, {
  sessionStartModeById,
} from './builder-form/BuilderPromptComposer.jsx';
import { buildLoopPayload, buildSessionPayload } from './builder-form/buildBuilderPayload.js';

function clearedPrompt(defaultPrompt) {
  if (String(defaultPrompt || '').trim()) return defaultPrompt;
  return '';
}

export default function BuilderForm({
  onSubmit,
  onCreateLoop,
  onUpdateLoop,
  onDeleteLoop,
  editingLoop,
  loading,
  repoFullName: repoFullNameProp,
  isGlobal: isGlobalProp = false,
  allowRepoChoice = false,
  defaultPrompt,
  mode: modeProp,
}) {
  const { repos, loading: loadingRepos } = useRepoContext();
  const { currentUser: userSettings } = useCurrentUser();
  const { cursorModelPrefs, setCursorModelPref } = useCursorModelPrefs();
  const {
    persistKey,
    store: draftStore,
    clearStore,
    hasPersistedPromptRef,
    seededDefaultSkillsRef,
    seededUsageLimitsRef,
    targetScope,
    setTargetScopeMemory,
    setTargetScopeFromUser,
    isGlobal,
    repoFullName,
    localRepo,
    selectedRepo,
    linkedRepo,
    branch,
    setBranch,
    initialPrompt,
    setInitialPrompt,
    branchName,
    setBranchName,
    autoPush,
    setAutoPush,
    usageLimitAction,
    setUsageLimitAction,
    usageLimitText,
    setUsageLimitText,
    agentConfigId,
    setAgentConfigIdRaw,
    model,
    setModel,
    modelParamsJson,
    setModelParamsJson,
    selectedPlugins,
    setSelectedPlugins,
    selectedAutoLoadSkills,
    setSelectedAutoLoadSkills,
    loopName,
    setLoopName,
    singleSession,
    setSingleSession,
    clearContext,
    setClearContext,
    includeLastLoopMessage,
    setIncludeLastLoopMessage,
    initialMessage,
    setInitialMessage,
    newBranch,
    setNewBranch,
    setNewBranchFromUser,
    loopEnabled,
    setLoopEnabled,
    isShared,
    setIsShared,
    schedule,
    setSchedule,
    setScheduleFromUser,
    hydratedLoopKeyRef,
    scheduleFieldsDirtyRef,
    scheduleFieldsEditGenRef,
  } = useBuilderFormDraft({
    editingLoop,
    modeProp,
    allowRepoChoice,
    isGlobalProp,
    repoFullNameProp,
    defaultPrompt,
    repos,
    loadingRepos,
    userSettings,
  });

  /** Below md (default + sm): three-line composer so wrapped placeholders stay visible. */
  const isBelowMd = useMediaQuery('(max-width: 767px)');
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState(null);
  const [modeState, setModeState] = useState(editingLoop ? 'loop' : 'session');
  const mode = modeProp ?? modeState;
  const builderModeControlled = modeProp !== undefined;
  const [sessionStartMode, setSessionStartMode] = useState('new-branch');
  const loopReadOnly = Boolean(
    editingLoop && userSettings && !isSessionOwner(editingLoop, userSettings)
  );
  // Whether the initial SDK/model seeding (agent defaults or last session) has resolved;
  // the models fetch waits for it so the persisted default never resolves against
  // another SDK's list.
  const [sdkModelSeeded, setSdkModelSeeded] = useState(false);
  /** Bumped when Clear runs so mount-style seed effects re-run without a scope change. */
  const [formSeedToken, setFormSeedToken] = useState(0);
  /** Last repo/global scope we applied lastUsed() for — avoids clobbering manual picks on user/config refetches. */
  const lastSeededScopeRef = useRef(null);
  const { configOptions, loading: configsLoading } = useAgentConfigs();
  const { getMeta } = useSdkMetas();
  const selectedConfig =
    configOptions.find((c) => c.key === String(agentConfigId)) ?? configOptions[0] ?? null;
  const agentSdk = selectedConfig?.sdk ?? '';
  const sdkMeta = getMeta(agentSdk);
  const usesModelParams = sdkMeta?.supportsModelParams === true;
  const appliesUserModelPrefs = sdkMeta?.appliesUserModelPrefs === true;

  const applyConfigAndModel = (nextConfigId, modelId, paramsJson) => {
    if (nextConfigId) setAgentConfigIdRaw(String(nextConfigId));
    if (modelId != null) setModel(modelId || '');
    setModelParamsJson(paramsJson ?? null);
  };

  const setAgentConfigId = (nextId) => {
    setAgentConfigIdRaw(String(nextId));
    const picked = configOptions.find((c) => c.key === String(nextId));
    const fromDefault = localStateFromConfigDefault(picked);
    setModel(fromDefault.model);
    setModelParamsJson(fromDefault.modelParamsJson);
  };

  const { models, stale: modelsStale } = useAgentConfigModels(agentConfigId, {
    enabled:
      Boolean(agentConfigId) &&
      (Boolean(editingLoop) || sdkModelSeeded) &&
      (isGlobal || Boolean(selectedRepo?.id)),
  });

  const agentConfigOptions = configOptions;
  const hasAgentConfig = configOptions.length > 0;

  useEffect(() => {
    if (!configOptions.length) return;
    if (!configOptions.some((c) => c.key === String(agentConfigId))) {
      setAgentConfigId(configOptions[0].key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configOptions, agentConfigId]);

  // Seed config/model/params from Settings → Agent session defaults (repo-scoped when a repo is
  // selected), else the most recent session for that scope. Re-run only when repo/global scope
  // changes — not when userSettings or configOptions refetch with new object identity.
  useEffect(() => {
    if (configsLoading) return;
    if (editingLoop || userSettings == null) return;
    if (!configOptions.length) {
      setSdkModelSeeded(true);
      return;
    }
    const seedScope = {
      isGlobal: Boolean(isGlobal),
      repoId: !isGlobal && selectedRepo?.id ? selectedRepo.id : null,
    };
    // A restored draft prompt means the persisted sdk/model/params were captured with it, so
    // keep them instead of re-seeding from agent defaults or the last session.
    if (hasPersistedPromptRef.current) {
      setSdkModelSeeded(true);
      lastSeededScopeRef.current = seedScope;
      return;
    }
    const prev = lastSeededScopeRef.current;
    if (prev && prev.isGlobal === seedScope.isGlobal && prev.repoId === seedScope.repoId) {
      return;
    }
    let cancelled = false;
    agentConfigsService
      .lastUsed(seedScope.repoId != null ? { repo_id: seedScope.repoId } : {})
      .then((resolved) => {
        if (cancelled) return;
        lastSeededScopeRef.current = seedScope;
        setSdkModelSeeded(true);
        if (!resolved?.agent_config_id) return;
        const configKey = String(resolved.agent_config_id);
        const exists = configOptions.some((c) => c.key === configKey);
        applyConfigAndModel(
          exists ? configKey : configOptions[0]?.key,
          resolved.model || null,
          resolved.model_params?.length ? JSON.stringify(resolved.model_params) : null
        );
      })
      .catch(() => {
        if (!cancelled) {
          lastSeededScopeRef.current = seedScope;
          setSdkModelSeeded(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scope + readiness only; configOptions read inside effect
  }, [editingLoop, userSettings?.id, configsLoading, selectedRepo?.id, isGlobal, formSeedToken]);

  const {
    branches,
    loading: loadingBranches,
    clearCacheAndReload,
    clearingCache,
  } = useGetBranches(selectedRepo);

  // Auto-select default branch when repo changes
  useEffect(() => {
    if (!repoFullName) {
      setBranch('');
      return;
    }
    // Wait for a real branch list before judging the branch — on mount the list is still empty
    // while loading is false, and replacing a restored branch with the repo default there would
    // both lose it and persist the default over the snapshot.
    if (loadingBranches || !branches.length) return;
    if (branch && branches.includes(branch)) return;
    const defaultBranch = selectedRepo?.default_branch || branches[0];
    if (defaultBranch) setBranch(defaultBranch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoFullName, selectedRepo?.default_branch, branches, formSeedToken]);

  useEffect(() => {
    if (isGlobal && sessionStartMode === 'same-branch') setSessionStartMode('new-branch');
  }, [isGlobal, sessionStartMode]);

  // Validate/default model once the list for the current config is loaded — never against a
  // stale list from the previous SDK.
  useEffect(() => {
    if (modelsStale || !models.length) return;
    const current = models.find((m) => m.id === model);
    if (current) {
      if (usesModelParams && !modelParamsJson) {
        setModelParamsJson(
          paramsJsonForModelChange(current, appliesUserModelPrefs ? cursorModelPrefs : undefined)
        );
      }
      return;
    }
    const fallback = defaultModelForSdk(models);
    if (!fallback) return;
    setModel(fallback.id);
    setModelParamsJson(
      paramsJsonForModelChange(fallback, appliesUserModelPrefs ? cursorModelPrefs : undefined)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, modelsStale]);

  const { availablePlugins, skillCatalog, mcpCatalog, mcpEnabled, setMcpEnabled } =
    useBuilderFormCatalogs({
      isGlobal,
      selectedRepo,
      editingLoop,
      persistKey,
      draftStore,
      seededDefaultSkillsRef,
      userSettings,
      formSeedToken,
      setSelectedAutoLoadSkills,
    });

  const isLoop = mode === 'loop';
  const hasMcpOrPlugins = mcpCatalog.length > 0 || availablePlugins.length > 0;
  const showBranchNameField = !isLoop && !isGlobal && sessionStartMode !== 'same-branch';
  // The dollar cap only exists under Continue: null = none, undefined = invalid text.
  const usageCap = usageLimitAction === 'continue' ? parseUsageLimit(usageLimitText) : null;
  const canSubmit =
    !loopReadOnly &&
    !loading &&
    usageCap !== undefined &&
    hasAgentConfig &&
    (isGlobal || (repos.length > 0 && repoFullName && branch)) &&
    (!isLoop || (Boolean(initialPrompt.trim()) && isScheduleComplete(schedule)));

  const clearForm = () => {
    if (editingLoop) return;
    const keepTarget = allowRepoChoice ? targetScope : null;
    clearStore();
    hasPersistedPromptRef.current = false;
    seededDefaultSkillsRef.current = false;
    seededUsageLimitsRef.current = false;
    lastSeededScopeRef.current = null;
    setSdkModelSeeded(false);

    setInitialPrompt(clearedPrompt(defaultPrompt));
    setUsageLimitAction(userSettings?.default_usage_limit_action ?? DEFAULT_USAGE_LIMIT_ACTION);
    setUsageLimitText(usageLimitInputText(userSettings?.default_usage_limit));
    setLoopName('');
    setSingleSession(false);
    setInitialMessage('');
    setNewBranch(true);
    setLoopEnabled(true);
    setSessionStartMode('new-branch');
    setSchedule(scheduleFromLoop(null));
    setFiles([]);
    setFileError(null);
    if (keepTarget) setTargetScopeMemory(keepTarget);
    const next = {};
    for (const server of mcpCatalog) next[String(server.id)] = !!server.enabled;
    setMcpEnabled(next);
    if (!isGlobal && repoFullName && branches.length) {
      const defaultBranch = selectedRepo?.default_branch || branches[0];
      if (defaultBranch && branches.includes(defaultBranch)) setBranch(defaultBranch);
    }
    setFormSeedToken((n) => n + 1);
  };

  const handleClearForm = () => {
    if (loading) return;
    clearForm();
  };

  const payloadFields = {
    usesModelParams,
    models,
    model,
    modelParamsJson,
    appliesUserModelPrefs,
    cursorModelPrefs,
    isGlobal,
    repoFullName,
    branch,
    initialPrompt,
    files,
    branchName,
    autoPush,
    linkedRepo,
    usageLimitAction,
    usageCap,
    isShared,
    selectedPlugins,
    selectedAutoLoadSkills,
    mcpEnabled,
    agentConfigId,
    loopName,
    singleSession,
    initialMessage,
    clearContext,
    includeLastLoopMessage,
    loopEnabled,
    schedule,
    newBranch,
  };

  const activeSessionStartMode = sessionStartModeById(sessionStartMode);

  const handleStartSession = async () => {
    if (!canSubmit) return;
    const { createNewBranch } = activeSessionStartMode;
    const started = await onSubmit(buildSessionPayload({ ...payloadFields, createNewBranch }));
    if (started) clearForm();
  };

  const handleSaveLoop = async () => {
    if (!canSubmit) return;
    const editGenAtSubmit = scheduleFieldsEditGenRef.current;
    try {
      if (editingLoop) {
        const saved = await onUpdateLoop(editingLoop.id, buildLoopPayload(payloadFields));
        if (scheduleFieldsEditGenRef.current === editGenAtSubmit) {
          scheduleFieldsDirtyRef.current = false;
          hydratedLoopKeyRef.current = loopScheduleHydrationKey(saved);
        }
      } else await onCreateLoop(buildLoopPayload(payloadFields));
    } catch (err) {
      toastError(editingLoop ? 'Failed to save loop' : 'Failed to create loop', err);
      return;
    }
    clearForm();
  };

  const handleComposerSubmit = async (e) => {
    e.preventDefault();
    if (isLoop) return handleSaveLoop();
    return handleStartSession();
  };

  const handleComposerModelChange = (modelId, paramsJson) => {
    setModel(modelId);
    setModelParamsJson(paramsJson ?? null);
  };

  const handleAddFiles = (picked) => {
    setFileError(null);
    setFiles((prev) => [...prev, ...picked]);
  };

  const handleRemoveFile = (index) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const showNewFormClear = !editingLoop;
  const showModeTabs = onCreateLoop && !builderModeControlled;
  const loopControls = isLoop ? (
    <LoopFormControls
      part="toggles"
      loopEnabled={loopEnabled}
      setLoopEnabled={setLoopEnabled}
      loopReadOnly={loopReadOnly}
      singleSession={singleSession}
      setSingleSession={setSingleSession}
      isGlobal={isGlobal}
      newBranch={newBranch}
      setNewBranchFromUser={setNewBranchFromUser}
    />
  ) : null;
  const singleSessionPanel = isLoop ? (
    <LoopFormControls
      part="singleSession"
      singleSession={singleSession}
      initialMessage={initialMessage}
      setInitialMessage={setInitialMessage}
      loopReadOnly={loopReadOnly}
      clearContext={clearContext}
      setClearContext={setClearContext}
      includeLastLoopMessage={includeLastLoopMessage}
      setIncludeLastLoopMessage={setIncludeLastLoopMessage}
    />
  ) : null;

  return (
    <div className="space-y-5">
      <BuilderFormHeader
        showNewFormClear={showNewFormClear}
        showModeTabs={showModeTabs}
        loading={loading}
        onClear={handleClearForm}
        userSettings={userSettings}
        configsLoading={configsLoading}
        hasAgentConfig={hasAgentConfig}
        loadingRepos={loadingRepos}
        isGlobal={isGlobal}
        repoCount={repos.length}
        editingLoop={editingLoop}
        loopReadOnly={loopReadOnly}
        onDeleteLoop={onDeleteLoop}
        mode={mode}
        setModeState={setModeState}
      />

      {isLoop ? (
        <LoopFormControls part="label" loopName={loopName} setLoopName={setLoopName} />
      ) : null}

      <BuilderAdvancedOptions
        section="scope"
        allowRepoChoice={allowRepoChoice}
        isGlobal={isGlobal}
        targetScope={targetScope}
        setTargetScopeFromUser={setTargetScopeFromUser}
        branch={branch}
        setBranch={setBranch}
        branches={branches}
        loadingBranches={loadingBranches}
        repoFullName={repoFullName}
        clearCacheAndReload={clearCacheAndReload}
        clearingCache={clearingCache}
      />

      <BuilderPromptComposer
        isLoop={isLoop}
        isGlobal={isGlobal}
        singleSession={singleSession}
        isBelowMd={isBelowMd}
        initialPrompt={initialPrompt}
        setInitialPrompt={setInitialPrompt}
        onSubmit={handleComposerSubmit}
        loading={loading}
        configsLoading={configsLoading}
        hasAgentConfig={hasAgentConfig}
        editingLoop={editingLoop}
        agentConfigId={agentConfigId}
        selectedConfig={selectedConfig}
        agentSdk={agentSdk}
        model={model}
        modelParamsJson={modelParamsJson}
        autoPush={autoPush}
        models={models}
        cursorModelPrefs={cursorModelPrefs}
        setCursorModelPref={setCursorModelPref}
        onModelChange={handleComposerModelChange}
        setAutoPush={setAutoPush}
        localRepo={localRepo}
        agentConfigOptions={agentConfigOptions}
        setAgentConfigId={setAgentConfigId}
        modelsStale={modelsStale}
        canSubmit={canSubmit}
        activeSessionStartMode={activeSessionStartMode}
        sessionStartMode={sessionStartMode}
        setSessionStartMode={setSessionStartMode}
        files={files}
        onAddFiles={handleAddFiles}
        onRemoveFile={handleRemoveFile}
        fileError={fileError}
      />

      {isLoop ? (
        <LoopFormControls
          part="schedule"
          schedule={schedule}
          onChange={setScheduleFromUser}
          disabled={loopReadOnly}
        />
      ) : null}

      <BuilderAdvancedOptions
        section="options"
        isShared={isShared}
        setIsShared={setIsShared}
        loopReadOnly={loopReadOnly}
        isLoop={isLoop}
        loopToggles={loopControls}
        singleSessionPanel={singleSessionPanel}
        usageLimitAction={usageLimitAction}
        setUsageLimitAction={setUsageLimitAction}
        usageLimitText={usageLimitText}
        setUsageLimitText={setUsageLimitText}
        skillCatalog={skillCatalog}
        selectedAutoLoadSkills={selectedAutoLoadSkills}
        setSelectedAutoLoadSkills={setSelectedAutoLoadSkills}
        showBranchNameField={showBranchNameField}
        branchName={branchName}
        setBranchName={setBranchName}
        hasMcpOrPlugins={hasMcpOrPlugins}
        mcpCatalog={mcpCatalog}
        mcpEnabled={mcpEnabled}
        setMcpEnabled={setMcpEnabled}
        availablePlugins={availablePlugins}
        selectedPlugins={selectedPlugins}
        setSelectedPlugins={setSelectedPlugins}
        editingLoop={editingLoop}
        defaultUsageLimitAction={
          userSettings?.default_usage_limit_action ?? DEFAULT_USAGE_LIMIT_ACTION
        }
      />

      {isLoop && !loopReadOnly ? (
        <LoopFormControls
          part="save"
          canSubmit={canSubmit}
          onSave={() => handleSaveLoop()}
          loading={loading}
          editing={Boolean(editingLoop)}
        />
      ) : null}
    </div>
  );
}
