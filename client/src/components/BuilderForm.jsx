import { useState, useEffect, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { HelpCircle, Repeat, Trash2 } from 'lucide-react';
import Alert from './Alert.jsx';
import GithubIcon from './svg/GithubIcon.jsx';
import LoopScheduleFields from './LoopScheduleFields.jsx';
import Tooltip from './Tooltip.jsx';
import {
  scheduleFromLoop,
  schedulePayload,
  isScheduleComplete,
  shouldHydrateLoopScheduleFields,
  loopScheduleHydrationKey,
} from '../utils/loopSchedule.js';
import {
  agentConfigsService,
  mcpServersService,
  pluginsService,
  sessionsService,
  skillsService,
} from '../feathers.js';
import { feathersFindPage } from '../queries/feathersFinders.js';
import { useCurrentUser } from '../context/CurrentUserContext.jsx';
import { localStateFromConfigDefault } from '../utils/agentConfigDefaultModel.js';
import { useAgentConfigs } from '../hooks/useAgentConfigs.js';
import { useSdkMetas } from '../hooks/useSdkMetas.js';
import { useAgentConfigModels } from '../hooks/useAgentConfigModels.js';
import { toastError } from '../utils/toastError.jsx';
import { useRepoContext, GLOBAL_SCOPE } from '../context/RepoContext.jsx';
import { useGetBranches } from '../hooks/useGetBranches.js';
import { usePersistentState } from '../hooks/usePersistentState.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { useCursorModelPrefs } from '../hooks/useAgentPreferences.js';
import AgentMessageComposer from './AgentMessageComposer.jsx';
import { PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';
import ComposerPrimaryMenuAddon from './ComposerPrimaryMenuAddon.jsx';
import FileAttachmentPicker from './FileAttachmentPicker.jsx';
import SearchableSelect from './SearchableSelect';
import SkillPreloadSelect from './SkillPreloadSelect.jsx';
import RepoPicker from './RepoPicker.jsx';
import { autoPushEnabledForRepo, isLocalRepo } from '../utils/repoDisplayName.js';
import { isMobile } from '../utils/isMobile.js';
import {
  applyParamOverrides,
  defaultModelForSdk,
  paramsJsonForModelChange,
  stringifyModelParams,
} from '../utils/models.js';
import Toggle from './Toggle.jsx';
import UsageLimitActionSelect from './UsageLimitActionSelect.jsx';
import UsageLimitInput from './UsageLimitInput.jsx';
import {
  DEFAULT_USAGE_LIMIT_ACTION,
  parseUsageLimit,
  usageLimitInputText,
} from '../utils/usageLimitActions.jsx';
import { isSessionOwner } from '@baguette/shared/session-sharing.js';
import { resolveBuilderDefaultTargetScope } from '@baguette/shared/default-repository.js';
import { INPUT_CLASS, INLINE_SECONDARY_LINK_CLASS } from '../utils/ui.js';
import { DROPDOWN_PANEL_CLASS } from '../utils/dropdownPanel.js';

function parseRepoFullName(full) {
  if (!full) return { owner: '', name: '' };
  const i = full.indexOf('/');
  if (i === -1) return { owner: full, name: '' };
  return { owner: full.slice(0, i), name: full.slice(i + 1) };
}

function sameStringArray(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((item, i) => item === b[i]);
}

// Form settings are only captured to localStorage while the prompt has text, so idle visits and
// empty-prompt "just open a session" runs never overwrite the last composed snapshot. targetScope
// is persisted only after the user changes the repo picker — server defaults stay in memory so each
// All-sessions visit can load the latest created repo session again unless the user chose a repo.
const hasPromptText = (store) => Boolean((store.prompt ?? '').trim());

/** How a one-shot session starts (Start button); menu picks mode without submitting. */
const SESSION_START_MODES = [
  {
    id: 'new-branch',
    label: 'New branch',
    subtitle: 'on a new branch',
    hint: 'Branches out of the selected branch, which creates a new PR.',
    createNewBranch: true,
    repoOnly: false,
  },
  {
    id: 'same-branch',
    label: 'Same branch',
    subtitle: 'on the same branch',
    hint: 'Work on the selected branch without creating a new one.',
    createNewBranch: false,
    repoOnly: true,
  },
];

function loopSaveButtonLabel(loading, editing) {
  if (loading) return editing ? 'Saving…' : 'Creating…';
  return editing ? 'Save' : 'Create';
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
  const isLoopMode = modeProp === 'loop';
  const persistKey = editingLoop
    ? null
    : isLoopMode
      ? allowRepoChoice
        ? 'builder-loop-form-all'
        : `builder-loop-form-${isGlobalProp ? 'global' : repoFullNameProp}`
      : allowRepoChoice
        ? 'builder-form-all'
        : `builder-form-${isGlobalProp ? 'global' : repoFullNameProp}`;
  const persistentState = usePersistentState(persistKey);
  // Whether this mount hydrated from a snapshot that captured prompt text. Such snapshots only
  // exist through hasPromptText, so their sdk/model/params picks are intentional and should not
  // be re-seeded from agent defaults or the last session.
  const hasPersistedPromptRef = useRef(Boolean(persistKey && hasPromptText(persistentState.store)));
  const seededDefaultSkillsRef = useRef(false);
  const seededUsageLimitsRef = useRef(false);
  /** Last repo/global scope we applied lastUsed() for — avoids clobbering manual picks on user/config refetches. */
  const lastSeededScopeRef = useRef(null);
  // True once the user picks a repo, or this mount restored a saved pick. Server defaults stay
  // in memory so the next visit can fetch the latest created repo session again.
  const userChoseTargetScopeRef = useRef(
    Boolean(persistKey && Object.hasOwn(persistentState.store, 'targetScope'))
  );
  const { repos, loading: loadingRepos } = useRepoContext();
  const { currentUser: userSettings } = useCurrentUser();
  const { cursorModelPrefs, setCursorModelPref } = useCursorModelPrefs();
  const defaultTarget = editingLoop
    ? editingLoop.is_global
      ? GLOBAL_SCOPE
      : editingLoop.repo_full_name
    : allowRepoChoice
      ? GLOBAL_SCOPE
      : isGlobalProp
        ? GLOBAL_SCOPE
        : repoFullNameProp;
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
  const repoFullName = allowRepoChoice ? (isGlobal ? null : targetScope) : repoFullNameProp;
  const linkedRepo = repos.find((r) => r.full_name === repoFullName);
  const localRepo = !isGlobal && Boolean(repoFullName) && isLocalRepo(linkedRepo ?? repoFullName);
  /** Below md (default + sm): three-line composer so wrapped placeholders stay visible. */
  const isBelowMd = useMediaQuery('(max-width: 767px)');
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
    editingLoop?.auto_push !== undefined ? !!editingLoop.auto_push : true,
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
  const [availablePlugins, setAvailablePlugins] = useState([]);
  const [skillCatalog, setSkillCatalog] = useState([]);
  const [mcpCatalog, setMcpCatalog] = useState([]);
  const [mcpEnabled, setMcpEnabled] = useState({});
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState(null);
  const [modeState, setModeState] = useState(editingLoop ? 'loop' : 'session');
  const mode = modeProp ?? modeState;
  const builderModeControlled = modeProp !== undefined;
  const [sessionStartMode, setSessionStartMode] = useState('new-branch');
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
    editingLoop?.enabled === undefined ? true : !!editingLoop.enabled,
    { persistWhen: hasPromptText }
  );
  const [isShared, setIsShared] = persistentState.useState('isShared', !!editingLoop?.is_shared, {
    persistWhen: hasPromptText,
  });
  const loopReadOnly = Boolean(
    editingLoop && userSettings && !isSessionOwner(editingLoop, userSettings)
  );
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
  }, [editingLoop]);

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

  // Whether the initial SDK/model seeding (agent defaults or last session) has resolved;
  // the models fetch waits for it so the persisted default never resolves against
  // another SDK's list.
  const [sdkModelSeeded, setSdkModelSeeded] = useState(false);
  /** Bumped when Clear runs so mount-style seed effects re-run without a scope change. */
  const [formSeedToken, setFormSeedToken] = useState(0);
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

  const selectedRepo = useMemo(
    () => repos.find((r) => r.full_name === repoFullName),
    [repos, repoFullName]
  );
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

  useEffect(() => {
    pluginsService
      .find()
      .then((d) => setAvailablePlugins(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const repoId = isGlobal ? null : selectedRepo?.id;
    const defaultLabels = userSettings?.default_auto_load_skills ?? [];
    skillsService
      .listCatalog({ repo_id: repoId ?? undefined })
      .then((res) => {
        if (cancelled) return;
        const rows = res?.skills ?? [];
        setSkillCatalog(rows);
        const labels = new Set(rows.map((s) => s.label));
        setSelectedAutoLoadSkills((prev) => {
          const kept = prev.filter((item) => labels.has(item));
          if (kept.length) return sameStringArray(prev, kept) ? prev : kept;
          if (editingLoop || seededDefaultSkillsRef.current) {
            return sameStringArray(prev, kept) ? prev : kept;
          }
          if (persistKey && 'autoLoadSkills' in persistentState.store) {
            seededDefaultSkillsRef.current = true;
            return sameStringArray(prev, kept) ? prev : kept;
          }
          seededDefaultSkillsRef.current = true;
          const seeded = defaultLabels.filter((item) => labels.has(item));
          return sameStringArray(prev, seeded) ? prev : seeded;
        });
      })
      .catch((err) => {
        if (!cancelled) toastError('Failed to load skills', err);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- persistentState.store read for restored draft; omit store identity
  }, [
    isGlobal,
    selectedRepo?.id,
    editingLoop,
    persistKey,
    userSettings?.default_auto_load_skills,
    formSeedToken,
  ]);

  useEffect(() => {
    let cancelled = false;
    mcpServersService
      .find()
      .then((res) => {
        if (cancelled) return;
        const rows = res?.data ?? [];
        setMcpCatalog(rows);
        const stored = editingLoop?.mcp_servers;
        const useStored = stored && typeof stored === 'object';
        const next = {};
        for (const server of rows) {
          const key = String(server.id);
          if (useStored) next[key] = stored[key] === true || stored[server.id] === true;
          else next[key] = !!server.enabled;
        }
        setMcpEnabled(next);
      })
      .catch((err) => {
        if (!cancelled) toastError('Failed to load MCP servers', err);
      });
    return () => {
      cancelled = true;
    };
    // Reload defaults when opening a different loop. A new session form uses Settings toggles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingLoop?.id]);

  const isLoop = mode === 'loop';
  const hasMcpOrPlugins = mcpCatalog.length > 0 || availablePlugins.length > 0;
  const showBranchNameField = !isLoop && !isGlobal && sessionStartMode !== 'same-branch';
  const skillPreloadBlock =
    skillCatalog.length > 0 ? (
      <div>
        <label className="block text-sm font-medium text-secondary mb-1.5">Preload skills</label>
        <p className="text-xs text-faint mb-2">
          {isLoop
            ? 'Inject selected skills into the agent system prompt for every turn in sessions this loop starts.'
            : 'Inject selected skills into the agent system prompt for every turn in this session.'}
        </p>
        <SkillPreloadSelect
          skills={skillCatalog}
          value={selectedAutoLoadSkills}
          onChange={setSelectedAutoLoadSkills}
          disabled={loopReadOnly}
        />
      </div>
    ) : null;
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
    persistentState.clear();
    hasPersistedPromptRef.current = false;
    seededDefaultSkillsRef.current = false;
    seededUsageLimitsRef.current = false;
    lastSeededScopeRef.current = null;
    setSdkModelSeeded(false);

    setInitialPrompt(String(defaultPrompt || '').trim() ? defaultPrompt : '');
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

  const buildPayload = ({ createNewBranch = true }) => {
    const selectedModel = usesModelParams ? models.find((m) => m.id === model) : null;
    const parsedParams = (() => {
      if (!usesModelParams || !modelParamsJson) return null;
      try {
        const parsed = JSON.parse(modelParamsJson);
        return Array.isArray(parsed) && parsed.length ? parsed : null;
      } catch {
        return null;
      }
    })();
    let finalParams = parsedParams;
    if (appliesUserModelPrefs) {
      finalParams = applyParamOverrides(
        parsedParams ?? [],
        cursorModelPrefs,
        selectedModel?.variants ?? []
      );
    }
    return {
      isGlobal,
      repoFullName,
      branch,
      initialPrompt,
      files,
      model: model || undefined,
      modelParams: usesModelParams ? stringifyModelParams(finalParams) : undefined,
      createNewBranch,
      branchName: createNewBranch ? branchName || undefined : undefined,
      autoPush: autoPushEnabledForRepo(repoFullName, autoPush, linkedRepo),
      usageLimitAction,
      usageLimit: usageCap,
      isShared,
      plugins: selectedPlugins.length > 0 ? selectedPlugins : undefined,
      autoLoadSkills: selectedAutoLoadSkills.length > 0 ? selectedAutoLoadSkills : undefined,
      mcpServers: mcpEnabled,
      agentConfigId: agentConfigId ? Number(agentConfigId) : undefined,
    };
  };

  const activeSessionStartMode =
    SESSION_START_MODES.find((m) => m.id === sessionStartMode) ?? SESSION_START_MODES[0];

  const handleStartSession = async () => {
    if (!canSubmit) return;
    const { createNewBranch } = activeSessionStartMode;
    if (await onSubmit(buildPayload({ createNewBranch }))) clearForm();
  };

  // A loop replays the same session on a schedule, so it saves the form as a template instead
  // of starting anything now. Attached files are per-run inputs and are not carried over.
  const buildLoopPayload = () => {
    const payload = buildPayload({ createNewBranch: true });
    const initialMsg = singleSession ? initialMessage.trim() || null : null;
    if (payload.isGlobal) {
      return {
        is_global: true,
        name: loopName.trim() || null,
        prompt: payload.initialPrompt,
        initial_message: initialMsg,
        single_session: singleSession,
        clear_context: singleSession && clearContext,
        limit_context_to_last_message: singleSession && clearContext && includeLastLoopMessage,
        create_new_branch: false,
        auto_push: false,
        usage_limit_action: payload.usageLimitAction,
        usage_limit: payload.usageLimit,
        agent_config_id: payload.agentConfigId,
        model: payload.model ?? null,
        model_params: payload.modelParams ?? null,
        plugins: payload.plugins ?? [],
        mcp_servers: payload.mcpServers ?? {},
        is_shared: payload.isShared,
        enabled: loopEnabled,
        ...schedulePayload(schedule),
        auto_load_skills: selectedAutoLoadSkills,
      };
    }
    return {
      repo_full_name: payload.repoFullName,
      base_branch: payload.branch,
      name: loopName.trim() || null,
      prompt: payload.initialPrompt,
      initial_message: initialMsg,
      single_session: singleSession,
      clear_context: singleSession && clearContext,
      limit_context_to_last_message: singleSession && clearContext && includeLastLoopMessage,
      create_new_branch: newBranch,
      auto_push: autoPushEnabledForRepo(payload.repoFullName, payload.autoPush, linkedRepo),
      usage_limit_action: payload.usageLimitAction,
      usage_limit: payload.usageLimit,
      agent_config_id: payload.agentConfigId,
      model: payload.model ?? null,
      model_params: payload.modelParams ?? null,
      plugins: payload.plugins ?? [],
      mcp_servers: payload.mcpServers ?? {},
      auto_load_skills: selectedAutoLoadSkills,
      is_shared: payload.isShared,
      enabled: loopEnabled,
      ...schedulePayload(schedule),
    };
  };

  const handleSaveLoop = async () => {
    if (!canSubmit) return;
    const editGenAtSubmit = scheduleFieldsEditGenRef.current;
    try {
      if (editingLoop) {
        const saved = await onUpdateLoop(editingLoop.id, buildLoopPayload());
        if (scheduleFieldsEditGenRef.current === editGenAtSubmit) {
          scheduleFieldsDirtyRef.current = false;
          hydratedLoopKeyRef.current = loopScheduleHydrationKey(saved);
        }
      } else await onCreateLoop(buildLoopPayload());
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

  const composerPlaceholder = isLoop
    ? 'Describe what the agent should do on every run...'
    : isGlobal
      ? 'Ask the agent what you want to build or plan. Leave empty to just open a session.'
      : 'Ask the agent what you want to build or plan. Leave empty to just open a session on the selected branch.';

  const renderComposer = (attachButton = null) => (
    <AgentMessageComposer
      skipColumn
      formClassName=""
      resizable
      rows={isBelowMd ? 3 : 1}
      fitPlaceholderWhenEmpty={isBelowMd}
      value={initialPrompt}
      onChange={setInitialPrompt}
      onSubmit={handleComposerSubmit}
      placeholder={composerPlaceholder}
      disabled={!configsLoading && !hasAgentConfig}
      sending={loading}
      agentConfigKey={agentConfigId || selectedConfig?.key || agentSdk}
      model={model || null}
      params={modelParamsJson}
      autoPush={autoPush}
      models={models}
      cursorModelPrefs={cursorModelPrefs}
      onCursorModelPrefChange={setCursorModelPref}
      onModelChange={handleComposerModelChange}
      onAutoPushChange={setAutoPush}
      autoPushDisabled={localRepo}
      showAutoPushParam={!isGlobal}
      agentConfigOptions={agentConfigOptions}
      onAgentConfigChange={setAgentConfigId}
      configsLoading={configsLoading}
      modelsLoading={modelsStale && !models.length}
      canSend={canSubmit}
      submitDisabled={!canSubmit}
      submitLabel={isLoop ? (editingLoop ? 'Save' : 'Create') : loading ? 'Creating...' : 'Start'}
      showSubmitButton={!isLoop}
      submitSubtitle={!isLoop ? activeSessionStartMode.subtitle : undefined}
      sendAddon={
        !isLoop ? (
          <ComposerPrimaryMenuAddon
            disabled={loading}
            title="Start mode"
            panelClassName={`w-64 ${DROPDOWN_PANEL_CLASS} overflow-hidden py-1`}
            items={SESSION_START_MODES.filter((m) => !m.repoOnly || !isGlobal).map((m) => ({
              label: m.label,
              hint: m.hint,
              selected: m.id === sessionStartMode,
              onSelect: () => setSessionStartMode(m.id),
            }))}
          />
        ) : undefined
      }
      toolbarExtra={attachButton}
      autoFocus={!isMobile()}
    />
  );

  const handleAddFiles = (picked) => {
    setFileError(null);
    setFiles((prev) => [...prev, ...picked]);
  };

  const handleRemoveFile = (index) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const { owner: repoOwner, name: repoName } = parseRepoFullName(repoFullName);

  const showNewFormClear = !editingLoop;
  const showModeTabs = onCreateLoop && !builderModeControlled;

  return (
    <div className="space-y-5">
      {showNewFormClear && !showModeTabs ? (
        <div className="flex justify-end -mt-1">
          <button
            type="button"
            onClick={handleClearForm}
            disabled={loading}
            className="text-xs text-faint hover:text-secondary disabled:opacity-50"
          >
            Clear
          </button>
        </div>
      ) : null}
      {userSettings && !configsLoading && !hasAgentConfig && (
        <Alert variant="alert">
          Add an agent configuration in <Link to="/settings?tab=agent">Settings → Agent</Link> to
          start a session.
        </Alert>
      )}
      {!loadingRepos && !isGlobal && repos.length === 0 && (
        <Alert variant="info">
          Add a repository in <Link to="/settings?tab=repos">Settings → Repositories</Link> to start
          a coding session.
        </Alert>
      )}
      {/* A loop being edited stays a loop, so the tabs give way to a title and a way out. */}
      {editingLoop ? (
        <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line pb-2 -mt-1">
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
            <Repeat className="w-4 h-4 shrink-0 text-accent" />
            <span className="truncate">
              Editing loop
              {editingLoop.name ? <span className="text-faint"> · {editingLoop.name}</span> : ''}
              {loopReadOnly && editingLoop.owner?.username ? (
                <span className="text-faint"> · shared by {editingLoop.owner.username}</span>
              ) : null}
            </span>
          </div>
          {onDeleteLoop && !loopReadOnly && (
            <button
              type="button"
              onClick={onDeleteLoop}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-faint transition-colors hover:bg-control hover:text-danger"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden />
              Delete
            </button>
          )}
        </div>
      ) : showModeTabs ? (
        <div className="flex items-center justify-between gap-2 border-b border-line -mt-1">
          <div className="flex gap-1 min-w-0">
            {[
              { value: 'session', label: 'Session' },
              { value: 'loop', label: 'Loop' },
            ].map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => setModeState(tab.value)}
                className={`px-3 py-2 -mb-px text-sm font-medium border-b-2 transition-colors ${
                  mode === tab.value
                    ? 'border-brand text-fg'
                    : 'border-transparent text-faint hover:text-heading'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {showNewFormClear ? (
            <button
              type="button"
              onClick={handleClearForm}
              disabled={loading}
              className="shrink-0 text-xs text-faint hover:text-secondary disabled:opacity-50 pb-2"
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : null}

      {isLoop && (
        <div>
          <label className="block text-sm font-medium text-secondary mb-1">
            Loop label <span className="text-faint font-normal">(optional)</span>
          </label>
          <input
            type="text"
            value={loopName}
            onChange={(e) => setLoopName(e.target.value)}
            placeholder="Nightly dependency check"
            className={`${INPUT_CLASS} focus:border-transparent`}
          />
        </div>
      )}

      {(allowRepoChoice || !isGlobal) && (
        <div
          className={`grid grid-cols-1 gap-3 sm:gap-4 ${
            allowRepoChoice && !isGlobal ? 'sm:grid-cols-3' : ''
          }`}
        >
          {allowRepoChoice && (
            <div className="min-w-0">
              <label className="mb-1 block text-sm font-medium text-heading">Repository</label>
              <RepoPicker
                includeAllSessions={false}
                includeIntegrations={false}
                includeManage
                navigateOnSelect={false}
                syncContext={false}
                showOrgInLabel
                fullWidth
                matchTriggerWidth
                triggerClassName="bg-control border border-strong rounded-md px-3 py-2 text-fg hover:text-fg justify-between focus:outline-none focus:ring-2 focus:ring-brand/50 focus:border-transparent"
                value={targetScope}
                onChange={setTargetScopeFromUser}
              />
            </div>
          )}

          {!isGlobal && (
            <div className={`min-w-0 space-y-2 ${allowRepoChoice ? 'sm:col-span-2' : ''}`}>
              <div>
                <label className="mb-1 block text-sm font-medium text-heading">Branch</label>
                <div className="flex min-w-0 items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <SearchableSelect
                      value={branch}
                      onChange={setBranch}
                      options={branches}
                      loading={loadingBranches}
                      disabled={!repoFullName}
                      placeholder="Search branches..."
                      loadingText="Loading branches..."
                      emptyText="No branches found"
                      disabledText="Select a repository first"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => clearCacheAndReload()}
                    disabled={!repoFullName || loadingBranches || clearingCache}
                    title="Clear cache and reload branches"
                    className="shrink-0 self-start px-1 py-2.5 text-sm leading-none text-faint hover:text-secondary disabled:opacity-40"
                  >
                    ↺
                  </button>
                </div>
              </div>
              {!allowRepoChoice && (
                <p className="flex min-w-0 items-center gap-1.5 text-xs text-faint">
                  <GithubIcon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  {repoFullName ? (
                    <span className="min-w-0 truncate">
                      <span className="text-faint">{repoOwner}</span>
                      <span className="text-faint"> / </span>
                      <span className="text-fg-muted">{repoName}</span>
                    </span>
                  ) : (
                    <span className="text-faint">No repository selected</span>
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div>
        {isLoop && singleSession && (
          <label className="block text-sm font-medium text-secondary mb-1">Recurring prompt</label>
        )}
        {!isLoop && (
          <div className="flex flex-wrap items-baseline justify-end gap-2 mb-1">
            <Link
              to="/settings?tab=prompts#settings-prompt-builder"
              target="_blank"
              rel="noopener noreferrer"
              className={INLINE_SECONDARY_LINK_CLASS}
            >
              Configure the system prompt
            </Link>
          </div>
        )}
        {/* Attachments are a one-off input for a single run, so a loop takes the prompt alone. */}
        {isLoop ? (
          renderComposer()
        ) : (
          <FileAttachmentPicker
            files={files}
            onAdd={handleAddFiles}
            onRemove={handleRemoveFile}
            error={fileError}
          >
            {({ attachButton }) => renderComposer(attachButton)}
          </FileAttachmentPicker>
        )}
      </div>

      {isLoop && (
        <LoopScheduleFields
          schedule={schedule}
          onChange={setScheduleFromUser}
          disabled={loopReadOnly}
        />
      )}

      <div className="space-y-4 border-t border-line pt-4">
        <div className="text-sm font-medium text-heading">Options</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex items-center gap-2">
            <Toggle
              checked={isShared}
              onChange={setIsShared}
              disabled={loopReadOnly}
              label="Shared"
              className="gap-2"
            />
            <Tooltip
              content={
                <span className="block max-w-xs whitespace-normal leading-relaxed">
                  On: everyone on this Baguette instance can open this {isLoop ? 'loop' : 'session'}
                  .
                  <br />
                  Off: only you can access it.
                </span>
              }
            >
              <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
            </Tooltip>
          </div>

          {isLoop && (
            <>
              <div className="flex items-center gap-2">
                <Toggle
                  checked={loopEnabled}
                  onChange={setLoopEnabled}
                  disabled={loopReadOnly}
                  label="Enabled"
                  className="gap-2"
                />
                <Tooltip
                  content={
                    <span className="block max-w-xs whitespace-normal leading-relaxed">
                      On: the loop runs on its configured schedule and can be triggered with Run
                      now.
                      <br />
                      Off: the loop is paused and will not run automatically or via Run now.
                    </span>
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
                </Tooltip>
              </div>

              <div className="flex items-center gap-2">
                <Toggle
                  checked={singleSession}
                  onChange={setSingleSession}
                  disabled={loopReadOnly}
                  label="Single session"
                  className="gap-2"
                />
                <Tooltip
                  content={
                    <span className="block max-w-xs whitespace-normal leading-relaxed">
                      On: every run continues in the same session, on one worktree and branch.
                      <br />
                      Off: each run starts a fresh session on its own branch.
                    </span>
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
                </Tooltip>
              </div>

              <div className="flex items-center gap-2">
                <Toggle
                  checked={!isGlobal && newBranch}
                  onChange={setNewBranchFromUser}
                  disabled={isGlobal}
                  label="Create new branch"
                  title={isGlobal ? 'Global loops have no repository or branch' : undefined}
                  className="gap-2"
                />
                <Tooltip
                  content={
                    <span className="block max-w-xs whitespace-normal leading-relaxed">
                      On: runs branch out of the selected branch, which creates a new PR.
                      <br />
                      Off: runs work directly on the selected branch.
                    </span>
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
                </Tooltip>
              </div>
            </>
          )}
        </div>

        {isLoop && singleSession && (
          <div className="rounded-lg border border-strong bg-inset/40 p-3 sm:p-4 space-y-4">
            <div className="text-sm font-medium text-heading">Single session options</div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                Initial message{' '}
                <span className="text-faint font-normal">
                  (optional — sent before the recurring prompt only on new sessions)
                </span>
              </label>
              <textarea
                rows={3}
                value={initialMessage}
                onChange={(e) => setInitialMessage(e.target.value)}
                disabled={loopReadOnly}
                placeholder="Instructions sent before the recurring prompt when starting a new session…"
                className={`${INPUT_CLASS} resize-y`}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex items-center gap-2">
                <Toggle
                  checked={clearContext}
                  onChange={(next) => {
                    setClearContext(next);
                    if (!next) setIncludeLastLoopMessage(false);
                  }}
                  disabled={loopReadOnly}
                  label="Clear context"
                  className="gap-2"
                />
                <Tooltip
                  content={
                    <span className="block max-w-xs whitespace-normal leading-relaxed">
                      On: each run clears the agent SDK context, then sends the recurring prompt.
                      <br />
                      Off: the run keeps the existing conversation, compacted first when the SDK
                      supports it.
                    </span>
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
                </Tooltip>
              </div>
              <div className="flex items-center gap-2">
                {!clearContext ? (
                  <Tooltip
                    wrap
                    content={
                      <span className="block max-w-xs whitespace-normal leading-relaxed">
                        Turn on Clear context first. Carrying the last assistant message only
                        applies when each run clears SDK context.
                      </span>
                    }
                    className="inline-flex items-center"
                  >
                    <Toggle
                      checked={includeLastLoopMessage}
                      onChange={setIncludeLastLoopMessage}
                      disabled
                      label="Include last loop message"
                      className="gap-2"
                    />
                  </Tooltip>
                ) : (
                  <Toggle
                    checked={includeLastLoopMessage}
                    onChange={setIncludeLastLoopMessage}
                    disabled={loopReadOnly}
                    label="Include last loop message"
                    className="gap-2"
                  />
                )}
                <Tooltip
                  content={
                    <span className="block max-w-xs whitespace-normal leading-relaxed">
                      On: after clearing context, the previous assistant message is carried into the
                      next turn (shown as a placeholder in chat).
                      <br />
                      Off: only the recurring prompt is sent.
                    </span>
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
                </Tooltip>
              </div>
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-secondary mb-1">
            When a usage limit is reached
          </label>
          <UsageLimitActionSelect value={usageLimitAction} onChange={setUsageLimitAction} />
        </div>

        {usageLimitAction === 'continue' && (
          <div>
            <label className="block text-sm font-medium text-secondary mb-1">
              Overage Usage limit{' '}
              <span className="text-faint font-normal">
                (USD of credits this session may spend — empty for unlimited)
              </span>
            </label>
            <UsageLimitInput value={usageLimitText} onChange={setUsageLimitText} />
          </div>
        )}
        {skillPreloadBlock}
        {showBranchNameField && (
          <div>
            <label className="block text-sm font-medium text-secondary mb-1">
              New branch name{' '}
              <span className="text-faint font-normal">(optional, auto-generated if empty)</span>
            </label>
            <input
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="my-feature-branch"
              className={`${INPUT_CLASS} focus:border-transparent`}
            />
          </div>
        )}
      </div>

      {hasMcpOrPlugins && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          {mcpCatalog.length > 0 && (
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-secondary mb-1.5">MCP servers</label>
              <div className="space-y-1.5">
                {mcpCatalog.map((server) => (
                  <label
                    key={server.id}
                    className="flex cursor-pointer items-start gap-2 rounded-md border border-strong/80 bg-control/40 px-3 py-2"
                  >
                    <input
                      type="checkbox"
                      checked={!!mcpEnabled[String(server.id)]}
                      onChange={(e) =>
                        setMcpEnabled((prev) => ({
                          ...prev,
                          [String(server.id)]: e.target.checked,
                        }))
                      }
                      className="mt-0.5 rounded border-strong text-accent focus:ring-brand/50"
                    />
                    <span className="text-sm text-secondary leading-tight">
                      <span className="font-medium text-heading">{server.name}</span>
                      <span className="block text-xs font-normal text-faint mt-0.5">
                        {server.url}
                        {server.transport === 'sse' ? ' · not attached on Pi' : ''}
                      </span>
                      {server.description ? (
                        <span className="block text-xs font-normal text-secondary mt-0.5 whitespace-pre-wrap">
                          {server.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {availablePlugins.length > 0 && (
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-secondary mb-1.5">Plugins</label>
              <div className="space-y-1.5">
                {availablePlugins.map((plugin) => (
                  <label
                    key={plugin.id}
                    className="flex cursor-pointer items-start gap-2 rounded-md border border-strong/80 bg-control/40 px-3 py-2"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPlugins.includes(plugin.id)}
                      onChange={(e) =>
                        setSelectedPlugins((prev) =>
                          e.target.checked
                            ? [...prev, plugin.id]
                            : prev.filter((id) => id !== plugin.id)
                        )
                      }
                      className="mt-0.5 rounded border-strong text-accent focus:ring-brand/50"
                    />
                    <span className="text-sm text-secondary leading-tight">
                      <span className="font-medium text-heading">{plugin.name}</span>
                      <span className="block text-xs font-normal text-faint mt-0.5">
                        {plugin.marketplace_repo} · {plugin.plugin_path}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {isLoop && !loopReadOnly && (
        <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => handleSaveLoop()}
            className={PRIMARY_BUTTON_SIZED}
          >
            {loopSaveButtonLabel(loading, Boolean(editingLoop))}
          </button>
        </div>
      )}
    </div>
  );
}
