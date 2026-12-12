/** Codex agent SDK plugin metadata (see agent-sdks/registry.js). */
export const CODEX_AGENT_SDK_KEY = 'codex';
export const CODEX_AGENT_SDK_LABEL = 'Codex';
export const CODEX_AGENT_SERVICE_PATH = 'codex-agent';

/** ACP auth method advertised by `@agentclientprotocol/codex-acp`. */
export const CODEX_ACP_AUTH_METHOD = 'api-key';

/** ACP auth method for the ChatGPT device-code login (no browser on the server). */
export const CODEX_ACP_DEVICE_CODE_AUTH_METHOD = 'chat-gpt-device-code';

export const CODEX_ACP_INSTALL_HINT =
  'Install with `npm install -g @agentclientprotocol/codex-acp` or set CODEX_ACP_BIN in Extra env.';
