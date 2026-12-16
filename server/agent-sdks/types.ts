/**
 * Optional SDK plugin hooks. Runtime plugins are plain objects (see registry.js);
 * any of these fields may be omitted.
 */
export type AgentSdkDb = (table: string) => unknown;

export type AgentSdkPluginHooks = {
  /** Ensure a default `agent_configs` row for this SDK. Mock inserts one when enabled. */
  ensureDefaultConfig?: (
    db: AgentSdkDb,
    userId: number | string
  ) => Promise<number | null | undefined>;
  /** Process-level `unhandledRejection` filter. Claude matches its query-close message. */
  isBenignUnhandledRejection?: (reason: unknown) => boolean;
  /** Mount extra Feathers services this plugin owns (Codex: `codex-login`). */
  registerServices?: (app: unknown, deps?: unknown) => void;
  /**
   * Settings can list models before an agent config row exists.
   * False for mock; true for real SDKs. Serialized on `getSdkMetas()`.
   */
  supportsUnboundModelListing?: boolean;
};
