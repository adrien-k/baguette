import { useEffect, useMemo, useRef } from 'react';
import { sessionsService } from '../../feathers.js';
import { feathersFindPage } from '../../queries/feathersFinders.js';
import { usePersistentState } from '../../hooks/usePersistentState.js';
import { GLOBAL_SCOPE } from '@baguette/shared/session-scope.js';
import { isLocalRepo } from '../../utils/repoDisplayName.js';
import {
  scheduleFromLoop,
  shouldHydrateLoopScheduleFields,
  loopScheduleHydrationKey,
} from '../../utils/loopSchedule.js';
import { resolveBuilderDefaultTargetScope } from '@baguette/shared/default-repository.js';
import { DEFAULT_USAGE_LIMIT_ACTION, usageLimitInputText } from '../../utils/usageLimitActions.jsx';

// Form settings are only captured to localStorage while the prompt has text, so idle visits and
// empty-prompt "just open a session" runs never overwrite the last composed snapshot. targetScope
// is persisted only after the user changes the repo picker — server defaults stay in memory so each
// All-sessions visit can load the latest created repo session again unless the user chose a repo.
const hasPromptText = (store) => Boolean((store.prompt ?? '').trim());

function scopeStorageSuffix(allowRepoChoice, isGlobalProp, repoFullNameProp) {
  if (allowRepoChoice) return 'all';
  if (isGlobalProp) return 'global';
  return repoFullNameProp;
}

/** localStorage key for a new session or loop draft. Editing a loop never persists. */
function draftPersistKey({
  editingLoop,
  isLoopMode,
  allowRepoChoice,
  isGlobalProp,
  repoFullNameProp,
}) {
  if (editingLoop) return null;
  const scope = scopeStorageSuffix(allowRepoChoice, isGlobalProp, repoFullNameProp);
  if (isLoopMode) return `builder-loop-form-${scope}`;
  return `builder-form-${scope}`;
}

function defaultTargetScope({ editingLoop, allowRepoChoice, isGlobalProp, repoFullNameProp }) {
  if (editingLoop) {
    if (editingLoop.is_global) return GLOBAL_SCOPE;
    return editingLoop.repo_full_name;
  }
  if (allowRepoChoice || isGlobalProp) return GLOBAL_SCOPE;
  return repoFullNameProp;
}

function initialAutoPush(editingLoop) {
  if (editingLoop?.auto_push === undefined) return true;
  return !!editingLoop.auto_push;
}

function initialLoopEnabled(editingLoop) {
  if (editingLoop?.enabled === undefined) return true;
  return !!editingLoop.enabled;
}

function resolveRepoFullName(allowRepoChoice, isGlobal, targetScope, repoFullNameProp) {
  if (!allowRepoChoice) return repoFullNameProp;
  if (isGlobal) return null;
  return targetScope;
}

/**
 * Draft persistence, restoration gating, and All-sessions default-repo hydration
 * for the builder form. Field setters match `useState` and stay stable per storage key.
 */
export function useBuilderFormDraft({
  editingLoop,
  modeProp,
  allowRepoChoice = false,
  isGlobalProp = false,
  repoFullNameProp,
  defaultPrompt,
  repos,
  loadingRepos,
  userSettings,
}) {
  const isLoopMode = modeProp === 'loop';
  const persistKey = draftPersistKey({
    editingLoop,
    isLoopMode,
    allowRepoChoice,
    isGlobalProp,
    repoFullNameProp,
  });
  const persistentState = usePersistentState(persistKey);
  // Whether this mount hydrated from a snapshot that captured prompt text. Such snapshots only
  // exist through hasPromptText, so their sdk/model/params picks are intentional and should not
  // be re-seeded from agent defaults or the last session.
  const hasPersistedPromptRef = useRef(Boolean(persistKey && hasPromptText(persistentState.store)));
  const seededDefaultSkillsRef = useRef(false);
  const seededUsageLimitsRef = useRef(false);
  // True once the user picks a repo, or this mount restored a saved pick. Server defaults stay
  // in memory so the next visit can fetch the latest created repo session again.
  const userChoseTargetScopeRef = useRef(
    Boolean(persistKey && Object.hasOwn(persistentState.store, 'targetScope'))
  );
  const defaultTarget = defaultTargetScope({
    editingLoop,
    allowRepoChoice,
    isGlobalProp,
    repoFullNameProp,
  });
  const [targetScope, setTargetScopeMemory] = persistentState.useState(
    'targetScope',
    defaultTarget || GLOBAL_SCOPE,
    {
      persistWhen: () => userChoseTargetScopeRef.current,
    }
  );
  const setTargetScopeFromUser = (next) => {
    userChoseTargetScopeRef.current = true;
    setTargetScopeMemory(next);
  };
  const accountDefaultRepoId = userSettings?.default_repo_id;
  useEffect(() => {
    if (!allowRepoChoice || editingLoop || loadingRepos || userChoseTargetScopeRef.current) return;
    if (!userSettings) return;

    if (accountDefaultRepoId != null) {
      const scope = resolveBuilderDefaultTargetScope({
        defaultRepoId: accountDefaultRepoId,
        linkedRepos: repos,
        latestSession: null,
      });
      setTargetScopeMemory(scope);
      return;
    }

    let cancelled = false;
    feathersFindPage(sessionsService, {
      include_archived: true,
      $sort: { created_at: -1 },
      $limit: 1,
    })
      .then(({ rows }) => {
        if (cancelled || userChoseTargetScopeRef.current) return;
        const latest = rows[0];
        const scope = resolveBuilderDefaultTargetScope({
          defaultRepoId: null,
          linkedRepos: repos,
          latestSession: latest,
        });
        setTargetScopeMemory(scope);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    accountDefaultRepoId,
    allowRepoChoice,
    editingLoop,
    loadingRepos,
    repos,
    setTargetScopeMemory,
    userSettings,
  ]);

  const isGlobal = allowRepoChoice ? targetScope === GLOBAL_SCOPE : isGlobalProp;
  const repoFullName = resolveRepoFullName(
    allowRepoChoice,
    isGlobal,
    targetScope,
    repoFullNameProp
  );
  const selectedRepo = useMemo(
    () => repos.find((r) => r.full_name === repoFullName),
    [repos, repoFullName]
  );
  const linkedRepo = selectedRepo;
  const localRepo = !isGlobal && Boolean(repoFullName) && isLocalRepo(linkedRepo ?? repoFullName);

  const [branch, setBranch] = persistentState.useState('branch', editingLoop?.base_branch ?? '', {
    persistWhen: hasPromptText,
  });
  const [initialPrompt, setInitialPrompt] = persistentState.useState(
    'prompt',
    editingLoop?.prompt ?? defaultPrompt ?? ''
  );
  useEffect(() => {
    const trimmed = String(defaultPrompt || '').trim();
    if (!trimmed || editingLoop) return;
    setInitialPrompt(trimmed);
  }, [defaultPrompt, editingLoop, setInitialPrompt]);
  const [branchName, setBranchName] = persistentState.useState('branchName', '', {
    persistWhen: hasPromptText,
  });
  const [autoPush, setAutoPush] = persistentState.useState(
    'autoPush',
    initialAutoPush(editingLoop),
    {
      persistWhen: hasPromptText,
    }
  );
  const [usageLimitAction, setUsageLimitAction] = persistentState.useState(
    'usageLimitAction',
    editingLoop?.usage_limit_action ?? DEFAULT_USAGE_LIMIT_ACTION,
    { persistWhen: hasPromptText }
  );
  const [usageLimitText, setUsageLimitText] = persistentState.useState(
    'usageLimit',
    usageLimitInputText(editingLoop?.usage_limit),
    { persistWhen: hasPromptText }
  );
  useEffect(() => {
    if (localRepo) setAutoPush(false);
  }, [localRepo, setAutoPush]);
  const [agentConfigId, setAgentConfigIdRaw] = persistentState.useState(
    'agentConfigId',
    editingLoop?.agent_config_id ? String(editingLoop.agent_config_id) : '',
    { persistWhen: hasPromptText }
  );
  const [model, setModel] = persistentState.useState('model', editingLoop?.model ?? '', {
    persistWhen: hasPromptText,
  });
  const [modelParamsJson, setModelParamsJson] = persistentState.useState(
    'modelParams',
    editingLoop?.model_params ?? null,
    { persistWhen: hasPromptText }
  );
  const [selectedPlugins, setSelectedPlugins] = persistentState.useState(
    'plugins',
    editingLoop?.plugins ?? [],
    { persistWhen: hasPromptText }
  );
  const [selectedAutoLoadSkills, setSelectedAutoLoadSkills] = persistentState.useState(
    'autoLoadSkills',
    editingLoop?.auto_load_skills ?? [],
    { persistWhen: hasPromptText }
  );
  const [loopName, setLoopName] = persistentState.useState('loopName', editingLoop?.name ?? '');
  const [singleSession, setSingleSession] = persistentState.useState(
    'singleSession',
    !!editingLoop?.single_session,
    { persistWhen: hasPromptText }
  );
  const [clearContext, setClearContext] = persistentState.useState(
    'clearContext',
    !!(editingLoop?.clear_context ?? editingLoop?.limit_context_to_last_message),
    { persistWhen: hasPromptText }
  );
  const [includeLastLoopMessage, setIncludeLastLoopMessage] = persistentState.useState(
    'includeLastLoopMessage',
    !!editingLoop?.limit_context_to_last_message,
    { persistWhen: hasPromptText }
  );
  const [initialMessage, setInitialMessage] = persistentState.useState(
    'initialMessage',
    editingLoop?.initial_message ?? ''
  );
  const [newBranch, setNewBranch] = persistentState.useState(
    'newBranch',
    editingLoop?.create_new_branch ?? true,
    { persistWhen: hasPromptText }
  );
  const [loopEnabled, setLoopEnabled] = persistentState.useState(
    'loopEnabled',
    initialLoopEnabled(editingLoop),
    { persistWhen: hasPromptText }
  );
  const [isShared, setIsShared] = persistentState.useState('isShared', !!editingLoop?.is_shared, {
    persistWhen: hasPromptText,
  });
  const [schedule, setSchedule] = persistentState.useState(
    'loopSchedule',
    scheduleFromLoop(editingLoop),
    { persistWhen: hasPromptText }
  );
  const hydratedLoopKeyRef = useRef(null);
  const scheduleFieldsDirtyRef = useRef(false);
  const scheduleFieldsEditGenRef = useRef(0);
  const markScheduleFieldsDirty = () => {
    scheduleFieldsDirtyRef.current = true;
    scheduleFieldsEditGenRef.current += 1;
  };

  useEffect(() => {
    scheduleFieldsDirtyRef.current = false;
    hydratedLoopKeyRef.current = null;
  }, [editingLoop?.id]);
  const setScheduleFromUser = (next) => {
    markScheduleFieldsDirty();
    setSchedule(next);
  };
  const setNewBranchFromUser = (next) => {
    markScheduleFieldsDirty();
    setNewBranch(next);
  };

  useEffect(() => {
    if (!editingLoop) return;
    setLoopEnabled(!!editingLoop.enabled);
  }, [editingLoop, setLoopEnabled]);

  useEffect(() => {
    const recordKey = loopScheduleHydrationKey(editingLoop);
    if (
      !shouldHydrateLoopScheduleFields({
        recordKey,
        lastHydratedKey: hydratedLoopKeyRef.current,
        dirty: scheduleFieldsDirtyRef.current,
      })
    ) {
      return;
    }
    setSchedule(scheduleFromLoop(editingLoop));
    setNewBranch(!!editingLoop.create_new_branch);
    hydratedLoopKeyRef.current = recordKey;
  }, [
    editingLoop,
    editingLoop?.id,
    editingLoop?.updated_at,
    editingLoop?.schedule_type,
    editingLoop?.interval_minutes,
    editingLoop?.time_of_day,
    editingLoop?.days_of_week,
    editingLoop?.timezone,
    editingLoop?.create_new_branch,
    setSchedule,
    setNewBranch,
  ]);

  useEffect(() => {
    if (editingLoop || userSettings == null) return;
    if (seededUsageLimitsRef.current) return;
    if (
      persistKey &&
      ('usageLimitAction' in persistentState.store || 'usageLimit' in persistentState.store)
    ) {
      seededUsageLimitsRef.current = true;
      return;
    }
    const action = userSettings.default_usage_limit_action ?? DEFAULT_USAGE_LIMIT_ACTION;
    setUsageLimitAction(action);
    setUsageLimitText(usageLimitInputText(userSettings.default_usage_limit));
    seededUsageLimitsRef.current = true;
  }, [
    editingLoop,
    userSettings,
    persistKey,
    persistentState.store,
    setUsageLimitAction,
    setUsageLimitText,
  ]);

  return {
    persistKey,
    store: persistentState.store,
    clearStore: persistentState.clear,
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
  };
}
