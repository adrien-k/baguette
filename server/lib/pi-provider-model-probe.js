import { listAnthropicApiModels } from './anthropic-api/models.js';
import { listLunarouteGatewayModels } from './lunaroute-gateway-models.js';
import { opencodeInferenceProbeHeaders } from './opencode-probe-headers.js';
import { isLunaroutePiApiKeyEnvVar } from '../../shared/pi-api-key-env-vars.js';

const DEFAULT_TIMEOUT_MS = 20_000;

const ANTHROPIC_PI_ENV_VARS = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
]);

const ANTHROPIC_TOKEN_ENV_VARS = new Set(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN']);

const PROBE_API_RANK = {
  'openai-completions': 0,
  'openai-responses': 1,
  'anthropic-messages': 2,
  'google-generative-ai': 3,
};

/**
 * @param {string} envVar
 * @param {string} apiKey
 */
function anthropicProbeConfig(envVar, apiKey) {
  const useToken = ANTHROPIC_TOKEN_ENV_VARS.has(envVar);
  return {
    baseUrl: 'https://api.anthropic.com',
    apiKey: useToken ? null : apiKey,
    authToken: useToken ? apiKey : null,
  };
}

/**
 * @param {Response} res
 */
async function httpErrorDetail(res) {
  let detail = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    const msg = body?.error?.message ?? body?.message ?? body?.error;
    if (typeof msg === 'string' && msg.trim()) detail = msg.trim();
    else if (typeof msg === 'object' && msg?.message) detail = String(msg.message);
  } catch {
    /* ignore */
  }
  return detail;
}

/**
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch }} [options]
 */
async function fetchOpenAiCompatibleModelList(url, headers, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = options.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const res = await fetchImpl(url, { signal, headers });
  if (!res.ok) {
    const detail = await httpErrorDetail(res);
    const err = new Error(`Model list failed (${detail})`);
    err.status = res.status;
    throw err;
  }
  const body = await res.json();
  let entries = [];
  if (Array.isArray(body?.data)) entries = body.data;
  else if (Array.isArray(body?.models)) entries = body.models;
  return entries.length;
}

/**
 * @param {unknown} model
 * @returns {string | null}
 */
export function piCatalogProviderId(model) {
  if (!model || typeof model !== 'object') return null;
  const row = /** @type {{ provider?: unknown, providerId?: unknown, provider_id?: unknown }} */ (
    model
  );
  const value = row.provider ?? row.providerId ?? row.provider_id;
  if (value == null) return null;
  return String(value);
}

/**
 * @param {unknown} runtime
 * @param {string} providerId
 * @returns {Array<{ api?: string, baseUrl?: string, provider?: string }>}
 */
function catalogModelsForProvider(runtime, providerId) {
  if (typeof runtime?.getModels === 'function') {
    const models = runtime.getModels(providerId);
    if (Array.isArray(models) && models.length) return models;
  }
  if (typeof runtime?.getAvailableSnapshot !== 'function') return [];
  return runtime.getAvailableSnapshot().filter((m) => piCatalogProviderId(m) === providerId);
}

/**
 * OpenCode (and other multi-API providers) have no provider-level baseUrl.
 * Prefer an OpenAI-compatible model URL so GET /models works.
 * @param {{ baseUrl?: string, headers?: Record<string, string> } | undefined} provider
 * @param {Array<{ api?: string, baseUrl?: string }>} models
 * @returns {{ baseUrl: string, api: string | null, headers: Record<string, string> } | null}
 */
function resolveProbeTarget(provider, models) {
  const providerBase = provider?.baseUrl?.replace(/\/$/, '');
  if (providerBase) {
    return { baseUrl: providerBase, api: null, headers: provider.headers ?? {} };
  }
  const ranked = [...models]
    .filter((m) => typeof m.baseUrl === 'string' && m.baseUrl.trim())
    .sort((a, b) => {
      const ar = PROBE_API_RANK[a.api] ?? 4;
      const br = PROBE_API_RANK[b.api] ?? 4;
      return ar - br;
    });
  const picked = ranked[0];
  if (!picked?.baseUrl) return null;
  return {
    baseUrl: picked.baseUrl.replace(/\/$/, ''),
    api: picked.api ?? null,
    headers: provider?.headers ?? {},
  };
}

function isGoogleProbeTarget(providerId, target) {
  if (providerId === 'google') return true;
  if (target.api === 'google-generative-ai') return true;
  return /\/google(\/|$)/.test(target.baseUrl);
}

function isAnthropicProbeTarget(target) {
  if (target.api === 'anthropic-messages') return true;
  return /\/anthropic(\/|$)/.test(target.baseUrl);
}

/**
 * Network probe: list models using the provider's real API (not Pi's static catalog).
 *
 * @param {{ apiKey: string, envVar: string, providerId: string, config?: object | null, runtime?: { getProvider: (id: string) => { baseUrl?: string, headers?: Record<string, string> } | undefined, getModels?: (id: string) => unknown[], getAvailableSnapshot?: () => unknown[] }, signal?: AbortSignal, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ modelCount: number }>}
 */
export async function probePiProviderModelCatalog(input) {
  const { apiKey, envVar, providerId, config, runtime } = input;
  const signal = input.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const fetchImpl = input.fetchImpl ?? fetch;

  if (isLunaroutePiApiKeyEnvVar(envVar)) {
    const models = await listLunarouteGatewayModels(apiKey, { config, signal, fetchImpl });
    return { modelCount: models.length };
  }

  if (ANTHROPIC_PI_ENV_VARS.has(envVar)) {
    const models = await listAnthropicApiModels(anthropicProbeConfig(envVar, apiKey), {
      signal,
    });
    return { modelCount: models.length };
  }

  const provider = runtime?.getProvider(providerId);
  const catalog = catalogModelsForProvider(runtime, providerId);
  const target = resolveProbeTarget(provider, catalog);
  if (!target) {
    const err = new Error(`Cannot verify credentials for provider "${providerId}"`);
    err.status = 0;
    throw err;
  }

  const extraHeaders = opencodeInferenceProbeHeaders(target.baseUrl) ?? {};

  if (isGoogleProbeTarget(providerId, target)) {
    const url = `${target.baseUrl}/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchImpl(url, { signal, headers: extraHeaders });
    if (!res.ok) {
      const detail = await httpErrorDetail(res);
      const err = new Error(`Model list failed (${detail})`);
      err.status = res.status;
      throw err;
    }
    const body = await res.json();
    const entries = Array.isArray(body?.models) ? body.models : [];
    return { modelCount: entries.length };
  }

  if (isAnthropicProbeTarget(target)) {
    const models = await listAnthropicApiModels(
      { baseUrl: target.baseUrl, apiKey, authToken: null },
      { signal, extraHeaders }
    );
    return { modelCount: models.length };
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    ...target.headers,
    ...extraHeaders,
  };
  const modelCount = await fetchOpenAiCompatibleModelList(`${target.baseUrl}/models`, headers, {
    signal,
    fetchImpl,
  });
  return { modelCount };
}
