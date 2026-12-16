import { listCodexModels, clearCodexModelsCache } from './models.js';
import { runCodexConnectivityTest } from './connectivity.js';
import { resolveCodexAgentModelParams } from './model-params.js';
import { acpToolCallBuilders } from '../acp-mapping.ts';
import { registerGenericAgentService } from '../generic-agent-service.ts';
import { toolListToCodexMcpTools } from './adapt-tools.js';
import { createCodexDriver } from './driver.ts';
import { CODEX_AGENT_SDK_KEY, CODEX_AGENT_SDK_LABEL, CODEX_AGENT_SERVICE_PATH } from './meta.js';
import { registerCodexLoginService } from './codex-login.service.js';

/**
 * Codex agent SDK plugin (contract: `agent-sdks/registry.js`).
 * Driven via the `@agentclientprotocol/codex-acp` adapter and `AcpProcessDriver`.
 */
export const codexAgentSdkPlugin = {
  key: CODEX_AGENT_SDK_KEY,
  label: CODEX_AGENT_SDK_LABEL,
  servicePath: CODEX_AGENT_SERVICE_PATH,

  supportsModelParams: true,
  supportsUnboundModelListing: true,
  requiresModelParamsOnTurn: false,
  usesAgentPricingTable: true,
  storedSessionIdColumn: 'codex_session_id',
  requiresApiKey: false,
  chatGptLogin: true,

  credentialSchema: {
    envVarOptions: null,
    defaultEnvVar: null,
    hasApiUrl: false,
    secretPlaceholder: 'Optional OpenAI API key (or sign in with ChatGPT)',
    secretPlaceholderByEnvVar: null,
    credentialHelpBanner: {
      markdown: `No API key needed: click **Sign in with ChatGPT** below to run the device-code OAuth flow in your own browser. Login state is stored per Baguette account (each account gets its own \`CODEX_HOME\` under the Baguette data directory).

The server runs [\`@agentclientprotocol/codex-acp\`](https://github.com/agentclientprotocol/codex-acp) (\`codex-acp\` on \`PATH\`, or \`CODEX_ACP_BIN\` in Extra env). Alternatively paste an OpenAI API key — it is passed to the adapter as \`CODEX_API_KEY\`. Set \`CODEX_PATH\` in Extra env to point at a specific \`codex\` binary, or \`CODEX_HOME\` to override the per-user auth directory.`,
    },
  },

  registerServices(app) {
    registerCodexLoginService(app);
  },

  register(app, { servicePath } = {}) {
    registerGenericAgentService(
      app,
      {
        key: CODEX_AGENT_SDK_KEY,
        label: CODEX_AGENT_SDK_LABEL,
        servicePath: CODEX_AGENT_SERVICE_PATH,
        storedSessionIdColumn: 'codex_session_id',
        registerCompactionHook: true,
        createDriver: ({ app: svcApp, config }) => createCodexDriver({ app: svcApp, config }),
      },
      servicePath
    );
  },

  clearModelsCache(config) {
    return clearCodexModelsCache(config);
  },

  async listModels(config, { refresh = false, user = null } = {}) {
    const models = await listCodexModels(config, { refresh, user });
    return { models: models ?? [], rejected_models: [] };
  },

  testConnectivity(config, opts = {}) {
    return runCodexConnectivityTest(config, opts);
  },

  toolCallBuilders() {
    return acpToolCallBuilders();
  },

  resolveModelParams({ models, modelId, modelParams }) {
    return resolveCodexAgentModelParams({
      models,
      modelId,
      modelParams,
    });
  },

  adaptTools(genericToolList) {
    return toolListToCodexMcpTools(genericToolList);
  },

  hasStoredSession(agent) {
    return Boolean(agent?.codex_session_id);
  },

  normalizePickerModelId(id) {
    return id;
  },
};
