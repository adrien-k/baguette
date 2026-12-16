/**
 * Agent SDK manifest — the ONLY file that enumerates the built-in SDK plugins.
 * Each plugin is a self-contained folder under `agent-sdks/<sdk>/` (see the
 * contract in `./registry.js`).
 *
 * Importing this file registers every plugin on the module-level registry
 * (idempotent), so SDK-agnostic dispatchers can rely on the registry alone.
 */
import { claudeAgentSdkPlugin } from './claude/index.js';
import { cursorAgentSdkPlugin } from './cursor/index.js';
import { piAgentSdkPlugin } from './pi/index.js';
import { antigravityAgentSdkPlugin } from './antigravity/index.js';
import { codexAgentSdkPlugin } from './codex/index.js';
import { mockAgentSdkPlugin } from './mock/index.js';
import { registerSdkPlugin, registerSdkServices as invokeSdkRegisterServices } from './registry.js';

/** Built-in plugins in registration order (claude first — servicePathForSdk fallback). */
const allSdkPlugins = [
  claudeAgentSdkPlugin,
  cursorAgentSdkPlugin,
  piAgentSdkPlugin,
  antigravityAgentSdkPlugin,
  codexAgentSdkPlugin,
  mockAgentSdkPlugin,
];

/** Idempotently register all built-in plugins on the module-level registry. */
export function registerAllSdkPlugins() {
  for (const plugin of allSdkPlugins) {
    registerSdkPlugin(plugin);
  }
  return allSdkPlugins;
}

/** Register every SDK plugin (registry entry + Feathers service mount) on an app. */
export function registerAgentSdkServices(app) {
  registerAllSdkPlugins();
  for (const plugin of allSdkPlugins) {
    plugin.register(app);
  }
}

/**
 * Register plugin-owned Feathers services (for example Codex `codex-login`).
 * Idempotent plugin registration, then each plugin's optional `registerServices`.
 */
export function registerSdkServices(app, deps) {
  registerAllSdkPlugins();
  invokeSdkRegisterServices(app, deps);
}
