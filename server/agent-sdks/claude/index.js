import { listClaudeModels } from './gateway-models.js';
import { clearClaudeModelsCache } from './anthropic-models.js';
import { runClaudeConnectivityTest } from './connectivity.js';
import { resolveClaudeAgentModelParams } from './model-params.js';
import { acpToolCallBuilders } from '../acp-mapping.ts';
import { registerGenericAgentService } from '../generic-agent-service.ts';
import { ClaudeDriver } from './driver.ts';
import { claudeTiedSessionLoopCompaction } from './loop-compaction.ts';
import { parseCursorModelPrefsJson } from '../../../shared/cursor-model-prefs.js';
import { normalizeClaudeCodePickerModelId } from '../../../shared/claude-code-model-list.js';
import {
  ANTHROPIC_API_KEY_ENV,
  ANTHROPIC_AUTH_TOKEN_ENV,
  CLAUDE_API_KEY_ENV_OPTIONS,
} from '../../../shared/agent-config-api-key-env.js';
import { toolListToClaudeMcpServer } from './adapt-tools.js';
import { fetchClaudeSubscriptionLimits } from './subscription-limits.js';
import { resetUsageTotals } from './usage-totals.js';
import { normalizeAnthropicBaseUrl } from './env.js';
import { CLAUDE_AGENT_SDK_KEY, CLAUDE_AGENT_SDK_LABEL, CLAUDE_AGENT_SERVICE_PATH } from './meta.js';
import { SDK_QUERY_CLOSED_MESSAGE } from './claude-agent-sdk-constants.js';
import { CLAUDE_CREDENTIAL_HELP_BANNER } from './credential-help.js';

/**
 * Claude agent SDK plugin (contract: `agent-sdks/registry.js`).
 * Everything claude-specific is reachable from this folder; SDK-agnostic code
 * must use the registry, not imports from this file.
 */
export const claudeAgentSdkPlugin = {
  key: CLAUDE_AGENT_SDK_KEY,
  label: CLAUDE_AGENT_SDK_LABEL,
  servicePath: CLAUDE_AGENT_SERVICE_PATH,

  supportsModelParams: true,
  supportsUnboundModelListing: true,
  requiresModelParamsOnTurn: false,
  usesAgentPricingTable: false,
  storedSessionIdColumn: 'claude_session_id',

  credentialSchema: {
    envVarOptions: CLAUDE_API_KEY_ENV_OPTIONS,
    defaultEnvVar: ANTHROPIC_API_KEY_ENV,
    hasApiUrl: true,
    secretPlaceholder: 'sk-ant-…',
    secretPlaceholderByEnvVar: {
      [ANTHROPIC_AUTH_TOKEN_ENV]: 'sk-ant-oat…',
    },
    credentialHelpBanner: CLAUDE_CREDENTIAL_HELP_BANNER,
  },

  isBenignUnhandledRejection(reason) {
    return Boolean(
      reason &&
      typeof reason === 'object' &&
      'message' in reason &&
      reason.message === SDK_QUERY_CLOSED_MESSAGE
    );
  },

  register(app, { servicePath } = {}) {
    registerGenericAgentService(
      app,
      {
        key: CLAUDE_AGENT_SDK_KEY,
        label: CLAUDE_AGENT_SDK_LABEL,
        servicePath: CLAUDE_AGENT_SERVICE_PATH,
        storedSessionIdColumn: 'claude_session_id',
        supportsCompactionBeforeLoopRepeat: true,
        registerCompactionHook: false,
        emitAppErrorEvenWithWriter: true,
        compactBeforeLoop: (svcApp, args) => claudeTiedSessionLoopCompaction(svcApp, args),
        createDriver: ({ app: svcApp, config }) => new ClaudeDriver(svcApp, config),
      },
      servicePath
    );
  },

  listModels(config, { refresh = false, user = null } = {}) {
    return listClaudeModels(config, { refresh, user });
  },

  clearModelsCache(config) {
    return clearClaudeModelsCache(config);
  },

  testConnectivity(config) {
    return runClaudeConnectivityTest(config);
  },

  toolCallBuilders() {
    return acpToolCallBuilders();
  },

  resolveModelParams({ models, modelId, user }) {
    const cursorModelPrefs = parseCursorModelPrefsJson(user?.agent_preferences);
    return resolveClaudeAgentModelParams({
      models,
      modelId,
      modelParams: undefined,
      cursorModelPrefs,
    });
  },

  adaptTools(genericToolList) {
    return toolListToClaudeMcpServer(genericToolList);
  },

  hasStoredSession(agent) {
    return Boolean(agent?.claude_session_id);
  },

  normalizePickerModelId(id, pickerIds) {
    return normalizeClaudeCodePickerModelId(id, pickerIds);
  },

  normalizeApiUrl(url) {
    return normalizeAnthropicBaseUrl(url);
  },

  resetUsageTotals,

  fetchSubscriptionLimits: fetchClaudeSubscriptionLimits,
};
