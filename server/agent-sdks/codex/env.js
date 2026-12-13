import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { gitAuthorEnvFromUser } from '../../services/git-identity.js';
import { stripServerEnv } from '../../services/session-env.js';

/**
 * Parse `agent_configs.extra_env_json` safely into string key/value pairs.
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
export function parseExtraEnvJson(raw) {
  if (raw == null || raw === '') return {};
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    const key = String(k).trim();
    if (!key || v == null) continue;
    out[key] = String(v);
  }
  return out;
}

function isExecutableFile(candidate, fsImpl = fs) {
  if (!candidate) return false;
  try {
    fsImpl.accessSync(candidate, fsImpl.constants?.X_OK ?? fs.constants.X_OK);
    const stat = fsImpl.statSync(candidate);
    return !stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the `codex-acp` adapter executable.
 * Checks `CODEX_ACP_BIN`, `PATH`, and common user install locations.
 *
 * @param {Record<string, string>} [extraEnv]
 * @param {{ fsImpl?: typeof fs, env?: NodeJS.ProcessEnv, homedir?: string }} [opts]
 * @returns {string}
 */
export function resolveCodexAcpBinary(extraEnv = {}, opts = {}) {
  const fsImpl = opts.fsImpl ?? fs;
  const env = opts.env ?? process.env;
  const home = opts.homedir ?? os.homedir();

  const pathVar = extraEnv.PATH ?? env.PATH ?? '';
  const pathCandidates = pathVar
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map((dir) => path.join(dir, 'codex-acp'));

  const candidates = [
    extraEnv.CODEX_ACP_BIN,
    env.CODEX_ACP_BIN,
    ...pathCandidates,
    path.join(home, '.local', 'bin', 'codex-acp'),
    '/opt/homebrew/bin/codex-acp',
    '/usr/local/bin/codex-acp',
  ];

  const seen = new Set();
  for (const raw of candidates) {
    const candidate = typeof raw === 'string' ? raw.trim() : '';
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (isExecutableFile(candidate, fsImpl)) {
      return candidate;
    }
  }

  return 'codex-acp';
}

/**
 * Per-user Codex auth state directory (`CODEX_HOME`). Returns `null` when no
 * user context is available, leaving the CLI default (`~/.codex`) in place.
 * @param {number | string | null | undefined} userId
 * @param {{ dataDir?: string }} [opts]
 * @returns {string | null}
 */
export function codexHomeForUser(userId, { dataDir = DATA_DIR } = {}) {
  if (userId == null) return null;
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return null;
  return path.join(dataDir, 'codex-homes', String(id));
}

/**
 * Create `CODEX_HOME` when Baguette assigns it. The Codex adapter exits if the
 * path is missing.
 * @param {string | null | undefined} codexHome
 * @param {{ fsImpl?: typeof fs }} [opts]
 */
export function ensureCodexHomeDir(codexHome, { fsImpl = fs } = {}) {
  const dir = typeof codexHome === 'string' ? codexHome.trim() : '';
  if (!dir) return;
  fsImpl.mkdirSync(dir, { recursive: true });
}

/**
 * Per-session env overrides for codex-acp when the user is known (turn turns
 * and `completeText`). Isolates Codex login state per Baguette user; an
 * explicit `CODEX_HOME` in Extra env keeps its override (empty result).
 * @param {object | null | undefined} config
 * @param {number | null | undefined} userId
 * @returns {Record<string, string> | {}}
 */
export function codexSessionEnv(config, userId) {
  const extraEnv = extraEnvFromConfig(config);
  if (extraEnv.CODEX_HOME != null) return {};
  const home = codexHomeForUser(userId);
  if (!home) return {};
  ensureCodexHomeDir(home);
  return { CODEX_HOME: home };
}

/**
 * Extra env from a decrypted agent config (`extra_env_json`) or a driver config
 * that already renamed the field.
 * @param {object | null | undefined} config
 */
export function extraEnvFromConfig(config) {
  return parseExtraEnvJson(config?.extra_env_json ?? config?.extra_env);
}

/**
 * Build the subprocess environment for `codex-acp`.
 * A stored API key is passed as `CODEX_API_KEY` (the adapter prefers it over
 * `OPENAI_API_KEY`). Host keys are stripped so only the saved credential is used.
 * With a user context, `CODEX_HOME` points at a per-user directory so each
 * Baguette user has isolated Codex login state; an explicit `CODEX_HOME` in
 * Extra env still wins. No user context keeps the CLI default (`~/.codex`).
 * `NO_BROWSER=1` hides the adapter's browser login on a headless server unless
 * Extra env sets `NO_BROWSER` explicitly.
 *
 * @param {object | null | undefined} config
 * @param {object | null | undefined} [user]
 * @returns {Record<string, string | undefined>}
 */
export function buildCodexEnv(config, user = null) {
  const extraEnv = extraEnvFromConfig(config);
  const env = {
    ...stripServerEnv(process.env),
    ...extraEnv,
  };
  delete env.CODEX_API_KEY;
  delete env.OPENAI_API_KEY;
  const apiKey = typeof config?.api_key === 'string' ? config.api_key.trim() : '';
  if (apiKey) {
    env.CODEX_API_KEY = apiKey;
  }
  if (env.NO_BROWSER == null || env.NO_BROWSER === '') {
    env.NO_BROWSER = '1';
  }
  const home = codexHomeForUser(user?.id);
  if (home && extraEnv.CODEX_HOME == null) {
    env.CODEX_HOME = home;
  }
  if (user) {
    Object.assign(env, gitAuthorEnvFromUser(user));
  }
  if (env.CODEX_HOME) {
    ensureCodexHomeDir(env.CODEX_HOME);
  }
  return env;
}
