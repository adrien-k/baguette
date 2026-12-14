import crypto from 'node:crypto';
import os from 'node:os';
import * as cache from '../../lib/cache.js';
import { AcpProcessClient } from '../acp/acp-client.ts';
import {
  buildCodexEnv,
  codexHomeForUser,
  extraEnvFromConfig,
  resolveCodexAcpBinary,
} from './env.js';
import { CODEX_ACP_AUTH_METHOD } from './meta.js';

const MODELS_CACHE_TTL = 60 * 60;

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function modelsCacheKey(config, user = null) {
  const extraEnv = extraEnvFromConfig(config);
  const binary = resolveCodexAcpBinary(extraEnv);
  const secret = typeof config?.api_key === 'string' ? config.api_key.trim() : '';
  const home = codexHomeForUser(user?.id) ?? '';
  const tagSource = `${binary}|${secret}|${home}|${JSON.stringify(extraEnv)}`;
  const hash = crypto.createHash('sha256').update(tagSource).digest('hex').slice(0, 12);
  return `codex-models:${hash}`;
}

function flattenConfigSelectOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return [];
  const out = [];
  for (const item of rawOptions) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const nested of item.options) {
        if (nested && typeof nested === 'object' && nested.value != null) {
          out.push(nested);
        }
      }
      continue;
    }
    if (item.value != null) {
      out.push(item);
    }
  }
  return out;
}

function sortEffortOptions(options) {
  return [...options].sort((a, b) => {
    const ai = EFFORT_ORDER.indexOf(String(a.value).toLowerCase());
    const bi = EFFORT_ORDER.indexOf(String(b.value).toLowerCase());
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return String(a.value).localeCompare(String(b.value));
  });
}

function pickDefaultVariantIndex(sorted, currentValue) {
  if (currentValue) {
    const currentIdx = sorted.findIndex((entry) => String(entry.value) === String(currentValue));
    if (currentIdx >= 0) return currentIdx;
  }
  const medIdx = sorted.findIndex((entry) => String(entry.value).toLowerCase() === 'medium');
  if (medIdx >= 0) return medIdx;
  return 0;
}

function findSelectOption(configOptions, ids) {
  return configOptions.find((opt) => {
    if (!opt || opt.type !== 'select') return false;
    if (ids.includes(opt.id)) return true;
    return ids.includes(opt.category);
  });
}

function modelFromAvailable(model) {
  return {
    id: model.modelId,
    display_name: model.name ?? model.modelId,
    description: model.description ?? null,
    variants: null,
  };
}

/**
 * Convert an ACP `session/new` response into Baguette's model catalog.
 * Codex exposes the model and reasoning effort as session config options.
 *
 * @param {object | null | undefined} sessionResult
 */
export function mapCodexSessionModels(sessionResult) {
  const configOptions = Array.isArray(sessionResult?.configOptions)
    ? sessionResult.configOptions
    : [];
  const modelOption = findSelectOption(configOptions, ['model']);
  const effortOption = findSelectOption(configOptions, ['reasoning_effort', 'reasoning']);
  const baseOptions = flattenConfigSelectOptions(modelOption?.options);
  const effortOptions = sortEffortOptions(flattenConfigSelectOptions(effortOption?.options));
  const currentEffort =
    typeof effortOption?.currentValue === 'string' ? effortOption.currentValue : null;

  if (baseOptions.length > 0) {
    return baseOptions.map((opt) => {
      const baseId = String(opt.value);
      if (effortOptions.length === 0) {
        return {
          id: baseId,
          display_name: opt.name ?? baseId,
          description: opt.description ?? null,
          variants: null,
        };
      }
      const defaultIdx = pickDefaultVariantIndex(effortOptions, currentEffort);
      const variants = effortOptions.map((entry, idx) => ({
        display_name: entry.name ?? String(entry.value),
        description: entry.description ?? null,
        is_default: idx === defaultIdx,
        params: [{ id: 'reasoning_effort', value: String(entry.value) }],
      }));
      return {
        id: baseId,
        display_name: opt.name ?? baseId,
        description: opt.description ?? null,
        variants,
      };
    });
  }

  const availableModels = Array.isArray(sessionResult?.models?.availableModels)
    ? sessionResult.models.availableModels
    : [];
  return availableModels
    .filter((m) => typeof m?.modelId === 'string' && m.modelId !== '')
    .map(modelFromAvailable);
}

function isAuthRequiredError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code === -32000) return true;
  const message = typeof err.message === 'string' ? err.message : '';
  return /auth(entication)?\s*required/i.test(message);
}

/**
 * Open an ephemeral `codex-acp` session and authenticate with `api-key` when needed.
 *
 * @param {import('../acp/acp-client.ts').AcpClientLike} client
 * @param {{ apiKey?: string | null, cwd?: string }} [opts]
 */
export async function openEphemeralCodexSession(client, { apiKey = null, cwd = os.tmpdir() } = {}) {
  const init = await client.initialize();
  const tryNewSession = () => client.newSession({ cwd, mcpServers: [] });
  let sessionResult;
  try {
    sessionResult = await tryNewSession();
  } catch (err) {
    if (isAuthRequiredError(err) && apiKey) {
      await client.authenticate(CODEX_ACP_AUTH_METHOD);
      sessionResult = await tryNewSession();
    } else {
      throw err;
    }
  }
  return { init, sessionResult };
}

/**
 * List Codex models by opening a short-lived ACP session.
 *
 * @param {object | null | undefined} config
 * @param {{ refresh?: boolean, spawnClient?: Function }} [opts]
 */
export async function listCodexModels(config, { refresh = false, spawnClient, user = null } = {}) {
  const key = modelsCacheKey(config, user);
  if (refresh) await cache.clear(key);

  try {
    return await cache.fetch(key, MODELS_CACHE_TTL, async () => {
      const extraEnv = extraEnvFromConfig(config);
      const binary = resolveCodexAcpBinary(extraEnv);
      const env = buildCodexEnv(config, user);
      const client = spawnClient
        ? spawnClient({ binary, args: [], cwd: os.tmpdir(), env })
        : AcpProcessClient.spawn({ binary, args: [], cwd: os.tmpdir(), env });
      const apiKey = typeof config?.api_key === 'string' ? config.api_key.trim() : '';

      try {
        const { sessionResult } = await openEphemeralCodexSession(client, {
          apiKey: apiKey || null,
          cwd: os.tmpdir(),
        });
        if (sessionResult?.sessionId) {
          await client.closeSession(sessionResult.sessionId);
        }
        return mapCodexSessionModels(sessionResult);
      } finally {
        await client.close();
      }
    });
  } catch (err) {
    // Draft or unauthenticated Codex configs have no credentials yet on initial
    // modal load; return empty without caching so subsequent loads after login
    // still query the adapter. Explicit refresh still surfaces the error.
    if (!refresh && isAuthRequiredError(err)) {
      return [];
    }
    throw err;
  }
}

/**
 * Clear the cached Codex model catalog for this config.
 * @param {object | null | undefined} config
 */
export async function clearCodexModelsCache(config) {
  await cache.clear(modelsCacheKey(config));
}
