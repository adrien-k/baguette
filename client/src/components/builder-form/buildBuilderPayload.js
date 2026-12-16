import { autoPushEnabledForRepo } from '../../utils/repoDisplayName.js';
import { applyParamOverrides, stringifyModelParams } from '../../utils/models.js';
import { schedulePayload } from '../../utils/loopSchedule.js';

function parsedModelParams(usesModelParams, modelParamsJson) {
  if (!usesModelParams || !modelParamsJson) return null;
  try {
    const parsed = JSON.parse(modelParamsJson);
    if (Array.isArray(parsed) && parsed.length) return parsed;
    return null;
  } catch {
    return null;
  }
}

/** One-shot session create body. `createNewBranch` comes from the Start menu. */
export function buildSessionPayload({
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
  createNewBranch = true,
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
}) {
  const selectedModel = usesModelParams ? models.find((m) => m.id === model) : null;
  const parsedParams = parsedModelParams(usesModelParams, modelParamsJson);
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
}

/** Loop template saved from the same fields. Attached files are per-run and are not included. */
export function buildLoopPayload(fields) {
  const payload = buildSessionPayload({ ...fields, createNewBranch: true });
  const initialMsg = fields.singleSession ? fields.initialMessage.trim() || null : null;
  if (payload.isGlobal) {
    return {
      is_global: true,
      name: fields.loopName.trim() || null,
      prompt: payload.initialPrompt,
      initial_message: initialMsg,
      single_session: fields.singleSession,
      clear_context: fields.singleSession && fields.clearContext,
      limit_context_to_last_message:
        fields.singleSession && fields.clearContext && fields.includeLastLoopMessage,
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
      enabled: fields.loopEnabled,
      ...schedulePayload(fields.schedule),
      auto_load_skills: fields.selectedAutoLoadSkills,
    };
  }
  return {
    repo_full_name: payload.repoFullName,
    base_branch: payload.branch,
    name: fields.loopName.trim() || null,
    prompt: payload.initialPrompt,
    initial_message: initialMsg,
    single_session: fields.singleSession,
    clear_context: fields.singleSession && fields.clearContext,
    limit_context_to_last_message:
      fields.singleSession && fields.clearContext && fields.includeLastLoopMessage,
    create_new_branch: fields.newBranch,
    auto_push: autoPushEnabledForRepo(payload.repoFullName, payload.autoPush, fields.linkedRepo),
    usage_limit_action: payload.usageLimitAction,
    usage_limit: payload.usageLimit,
    agent_config_id: payload.agentConfigId,
    model: payload.model ?? null,
    model_params: payload.modelParams ?? null,
    plugins: payload.plugins ?? [],
    mcp_servers: payload.mcpServers ?? {},
    auto_load_skills: fields.selectedAutoLoadSkills,
    is_shared: payload.isShared,
    enabled: fields.loopEnabled,
    ...schedulePayload(fields.schedule),
  };
}
