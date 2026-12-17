/**
 * Agent model list prices (USD per 1M tokens): input, cache write, cache read, output.
 * Used to estimate session cost from per-turn token counts for every agent SDK.
 * Baguette does not persist billed USD from the Claude SDK `result`, and local
 * Cursor agents cannot report billed USD (`feature_unavailable` on `getUsage()`).
 *
 * PRICING_RULES below was generated from a copy-paste of
 * https://cursor.com/docs/models-and-pricing — update manually when list prices change.
 */

/** Public list-price references agents can paste from when filling missing rates. */
export const AGENT_MODEL_PRICING_DOC_URL = 'https://cursor.com/docs/models-and-pricing';

export const OPENROUTER_PRICING_DOC_URL = 'https://openrouter.ai/models';

/** Official provider pricing pages agents can fetch for fresh list prices. */
export const PROVIDER_PRICING_DOC_URLS = [
  'https://developers.openai.com/api/docs/pricing',
  'https://cloud.google.com/model-garden/pricing',
  'https://platform.claude.com/docs/en/about-claude/pricing',
];

/** Opening prompt for a Global session that fills missing usage model prices. */
export const FIX_MODEL_PRICING_PROMPT = [
  'Missing model prices were found on this Baguette instance.',
  'Call ListMissingModelPrices to list models with no cost.',
  `Then ask me to paste a USD-per-1M-token listing from ${AGENT_MODEL_PRICING_DOC_URL}, ${OPENROUTER_PRICING_DOC_URL}, ${PROVIDER_PRICING_DOC_URLS.join(', ')}, or another reasonable price reference — or fetch one of those pages.`,
  'Map listed rates onto the missing usage.model ids, call UpdateModelPricing, then RecomputeUsageCosts so stored usage costs update.',
].join(' ');

/**
 * Map provider model ids (e.g. Pi `glm-5.3-flash`) to ids in PRICING_RULES (`glm-5p3-flash`).
 * @param {string|null|undefined} modelId
 */
export function normalizeModelIdForPricing(modelId) {
  if (!modelId) return modelId;
  return String(modelId).replace(/(\d)\.(\d)/g, '$1p$2');
}

/**
 * Strip leading provider prefix(es) from a model id (e.g. `opencode-go/muse-ember-1.1` → `muse-ember-1.1`).
 * @param {string|null|undefined} modelId
 */
export function stripModelProviderPrefix(modelId) {
  if (!modelId) return modelId;
  const s = String(modelId);
  const idx = s.lastIndexOf('/');
  if (idx < 0) return s;
  return s.slice(idx + 1) || s;
}

/**
 * Candidate model ids to try when resolving pricing, from most specific to bare/normalized.
 * @param {string|null|undefined} modelId
 * @returns {string[]}
 */
export function modelIdPricingCandidates(modelId) {
  if (!modelId) return [];
  const raw = String(modelId);
  const candidates = [raw];
  const add = (id) => {
    if (id && !candidates.includes(id)) candidates.push(id);
  };
  add(normalizeModelIdForPricing(raw));
  const bare = stripModelProviderPrefix(raw);
  if (bare !== raw) {
    add(bare);
    add(normalizeModelIdForPricing(bare));
  }
  return candidates;
}

const M = 1_000_000;

/** @param {number} input @param {number|null|undefined} cacheWrite @param {number|null|undefined} cacheRead @param {number} output */
function rates(input, cacheWrite, cacheRead, output) {
  return {
    input,
    cacheWrite: cacheWrite ?? null,
    cacheRead: cacheRead ?? null,
    output,
  };
}

/**
 * @typedef {{ modelIds: string[], match?: Record<string, string>, rates: ReturnType<typeof rates> }} PricingRule
 */

/** More specific rules (more match keys) must sort before broader ones. */
const PRICING_RULES = [
  // Cursor — Grok 4.7 (256k/500k × standard/fast; reasoning_effort does not affect price)
  // Grok 4.7 500k (Fast): $6 / — / $1.5 / $18 per 1M tokens
  {
    modelIds: ['grok-4.7'],
    match: { context: '500k', fast: 'true' },
    rates: rates(6, null, 1.5, 18),
  },
  // Grok 4.7 500k: $4 / — / $1 / $12
  {
    modelIds: ['grok-4.7'],
    match: { context: '500k', fast: 'false' },
    rates: rates(4, null, 1, 12),
  },
  // Grok 4.7 (Fast): $4 / — / $1 / $12
  { modelIds: ['grok-4.7'], match: { fast: 'true' }, rates: rates(4, null, 1, 12) },
  // Grok 4.7: $2 / — / $0.5 / $6
  { modelIds: ['grok-4.7'], match: { fast: 'false' }, rates: rates(2, null, 0.5, 6) },
  { modelIds: ['grok-4.7'], match: {}, rates: rates(2, null, 0.5, 6) },
  // Grok 4.6
  { modelIds: ['grok-4.6'], match: { fast: 'true' }, rates: rates(4, null, 1, 12) },
  { modelIds: ['grok-4.6'], match: { fast: 'false' }, rates: rates(2, null, 0.5, 6) },
  { modelIds: ['grok-4.6'], match: {}, rates: rates(2, null, 0.5, 6) },
  // Grok 4.5
  { modelIds: ['grok-4.5'], match: { fast: 'true' }, rates: rates(4, null, 1, 18) },
  { modelIds: ['grok-4.5'], match: { fast: 'false' }, rates: rates(2, null, 0.5, 6) },
  { modelIds: ['grok-4.5'], match: {}, rates: rates(2, null, 0.5, 6) },
  // Composer 2.5
  { modelIds: ['composer-2.5'], match: { fast: 'true' }, rates: rates(3, null, 0.5, 15) },
  { modelIds: ['composer-2.5'], match: { fast: 'false' }, rates: rates(0.5, null, 0.2, 2.5) },
  { modelIds: ['composer-2.5'], match: {}, rates: rates(0.5, null, 0.2, 2.5) },

  // Anthropic
  {
    modelIds: ['claude-sonnet-4', 'claude-sonnet-4-5', 'claude-sonnet-4-6'],
    match: { context: '1m' },
    rates: rates(6, 7.5, 0.6, 22.5),
  },
  {
    modelIds: ['claude-opus-4-7'],
    match: { fast: 'true' },
    rates: rates(30, 37.5, 3, 150),
  },
  { modelIds: ['claude-sonnet-4'], match: {}, rates: rates(3, 3.75, 0.3, 15) },
  { modelIds: ['claude-sonnet-4-5'], match: {}, rates: rates(3, 3.75, 0.3, 15) },
  { modelIds: ['claude-sonnet-4-6'], match: {}, rates: rates(3, 3.75, 0.3, 15) },
  { modelIds: ['claude-sonnet-5', 'claude-sonnet-5-5'], match: {}, rates: rates(2, 2.5, 0.2, 10) },
  {
    modelIds: ['claude-haiku-4-5', 'claude-haiku-5-5'],
    match: {},
    rates: rates(1, 1.25, 0.1, 5),
  },
  { modelIds: ['claude-opus-4-5'], match: {}, rates: rates(5, 6.25, 0.5, 25) },
  { modelIds: ['claude-opus-4-6'], match: {}, rates: rates(5, 6.25, 0.5, 25) },
  { modelIds: ['claude-opus-4-7'], match: {}, rates: rates(5, 6.25, 0.5, 25) },
  { modelIds: ['claude-opus-4-8'], match: {}, rates: rates(5, 6.25, 0.5, 25) },
  { modelIds: ['claude-opus-5'], match: {}, rates: rates(5, 6.25, 0.5, 25) },
  { modelIds: ['claude-opus-5-5'], match: {}, rates: rates(4, 5, 0.2, 20) },
  { modelIds: ['claude-fable-5'], match: {}, rates: rates(10, 12.5, 1, 50) },
  { modelIds: ['claude-fable-5-1'], match: {}, rates: rates(10, 12.5, 0.25, 50) },

  // Google
  { modelIds: ['gemini-2.5-flash'], match: {}, rates: rates(0.3, null, 0.03, 2.5) },
  { modelIds: ['gemini-3-flash'], match: {}, rates: rates(0.5, null, 0.05, 3) },
  { modelIds: ['gemini-3-pro'], match: {}, rates: rates(2, null, 0.2, 12) },
  { modelIds: ['gemini-3-pro-image-preview'], match: {}, rates: rates(2, null, 0.2, 12) },
  { modelIds: ['gemini-3.1-pro'], match: {}, rates: rates(2, null, 0.2, 12) },
  { modelIds: ['gemini-3.5-flash'], match: {}, rates: rates(1.5, null, 0.15, 9) },
  { modelIds: ['gemini-3.6-flash'], match: {}, rates: rates(1.5, null, 0.15, 7.5) },
  { modelIds: ['gemini-3.7-flash'], match: {}, rates: rates(0.75, null, 0.075, 3.5) },
  { modelIds: ['gemini-3.8-flash'], match: {}, rates: rates(0.75, null, 0.075, 3.5) },

  // Z.ai
  { modelIds: ['glm-5.2'], match: {}, rates: rates(1.4, null, 0.26, 4.4) },
  // GLM 5.3: $1.4 / — / $0.26 / $4.4 per 1M tokens
  { modelIds: ['glm-5p3'], match: {}, rates: rates(1.4, null, 0.26, 4.4) },
  // GLM 5.3 Flash: $0.15 / — / $0.029 / $0.5
  { modelIds: ['glm-5p3-flash'], match: {}, rates: rates(0.15, null, 0.029, 0.5) },

  // OpenAI
  { modelIds: ['gpt-5'], match: {}, rates: rates(1.25, null, 0.125, 10) },
  { modelIds: ['gpt-5-fast'], match: {}, rates: rates(2.5, null, 0.25, 20) },
  { modelIds: ['gpt-5-mini'], match: {}, rates: rates(0.25, null, 0.025, 2) },
  { modelIds: ['gpt-5-codex'], match: {}, rates: rates(1.25, null, 0.125, 10) },
  { modelIds: ['gpt-5.1-codex'], match: {}, rates: rates(1.25, null, 0.125, 10) },
  { modelIds: ['gpt-5.1-codex-max'], match: {}, rates: rates(1.25, null, 0.125, 10) },
  { modelIds: ['gpt-5.1-codex-mini'], match: {}, rates: rates(0.25, null, 0.025, 2) },
  { modelIds: ['gpt-5.2'], match: {}, rates: rates(1.75, null, 0.175, 14) },
  { modelIds: ['gpt-5.2-codex'], match: {}, rates: rates(1.75, null, 0.175, 14) },
  { modelIds: ['gpt-5.3-codex'], match: {}, rates: rates(1.75, null, 0.175, 14) },
  { modelIds: ['gpt-5.4'], match: {}, rates: rates(2.5, null, 0.25, 15) },
  { modelIds: ['gpt-5.4-mini'], match: {}, rates: rates(0.75, null, 0.075, 4.5) },
  { modelIds: ['gpt-5.4-nano'], match: {}, rates: rates(0.2, null, 0.02, 1.25) },
  { modelIds: ['gpt-5.5'], match: {}, rates: rates(5, null, 0.5, 30) },
  { modelIds: ['gpt-5.6-luna'], match: {}, rates: rates(0.2, 0.25, 0.02, 1.2) },
  { modelIds: ['gpt-5.6-sol'], match: {}, rates: rates(4, 5, 0.4, 20) },
  { modelIds: ['gpt-5.6-terra'], match: {}, rates: rates(2, 2.5, 0.2, 12) },
  { modelIds: ['gpt-5.1'], match: {}, rates: rates(1.25, null, 0.125, 10) },

  // Moonshot
  { modelIds: ['kimi-k2.7-code'], match: {}, rates: rates(0.95, null, 0.19, 4) },
  { modelIds: ['kimi-k3'], match: {}, rates: rates(3, null, 0.3, 15) },

  // Meta
  { modelIds: ['muse-spark-1.3'], match: {}, rates: rates(1.25, null, 0.15, 4.25) },
];

function normalizeParamValue(id, value) {
  if (value == null) return '';
  if (id === 'context') return String(value).trim().toLowerCase();
  return String(value);
}

/** @param {string|null|undefined} raw JSON array of `{ id, value }` from sessions.model_params */
export function parseModelParamsJson(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return {};
    const map = {};
    for (const p of parsed) {
      if (p?.id != null) map[p.id] = normalizeParamValue(p.id, p.value);
    }
    return map;
  } catch {
    return {};
  }
}

/** @param {{ id: string, value: string }[]|null|undefined} params */
export function paramMapFromParamsArray(params) {
  if (!params?.length) return {};
  const map = {};
  for (const p of params) {
    if (p?.id != null) map[p.id] = normalizeParamValue(p.id, p.value);
  }
  return map;
}

function ruleSpecificity(rule) {
  return Object.keys(rule.match ?? {}).length;
}

function ruleMatches(rule, modelId, pmap) {
  if (!modelId || !rule.modelIds.includes(modelId)) return false;
  for (const [key, expected] of Object.entries(rule.match ?? {})) {
    const actual = pmap[key];
    if (normalizeParamValue(key, actual) !== normalizeParamValue(key, expected)) return false;
  }
  return true;
}

/**
 * @param {string|null|undefined} modelId
 * @param {Record<string, string>|{ id: string, value: string }[]|null|undefined} modelParams
 * @returns {PricingRule['rates']|null}
 */
export function lookupAgentModelPricing(modelId, modelParams) {
  if (!modelId) return null;
  const pmap = Array.isArray(modelParams)
    ? paramMapFromParamsArray(modelParams)
    : (modelParams ?? {});

  for (const id of modelIdPricingCandidates(modelId)) {
    const candidates = PRICING_RULES.filter((rule) => ruleMatches(rule, id, pmap));
    if (!candidates.length) continue;
    candidates.sort((a, b) => ruleSpecificity(b) - ruleSpecificity(a));
    return candidates[0].rates;
  }
  return null;
}

export function hasAgentModelPricing(modelId, modelParams) {
  return lookupAgentModelPricing(modelId, modelParams) != null;
}

/** @deprecated use lookupAgentModelPricing */
export const lookupCursorModelPricing = lookupAgentModelPricing;

/** @deprecated use hasAgentModelPricing */
export const hasCursorModelPricing = hasAgentModelPricing;

/** @param {number|null|undefined} usd */
function formatListPriceUsd(usd) {
  const value = Number(usd);
  if (!Number.isFinite(value)) return '—';
  const text = Number.isInteger(value) ? String(value) : String(value).replace(/\.?0+$/, '');
  return `$${text}`;
}

/**
 * Format a `{ input, cacheWrite, cacheRead, output }` rates object for UI tooltips.
 * @param {{ input: number, cacheWrite?: number|null, cacheRead?: number|null, output: number }|null|undefined} rates
 * @returns {{ header: string, rows: { label: string, value: string }[] }|null}
 */
export function describeRatesPricing(rates) {
  if (!rates) return null;
  const rows = [{ label: 'Input', value: formatListPriceUsd(rates.input) }];
  if (rates.cacheWrite != null) {
    rows.push({ label: 'Cache write', value: formatListPriceUsd(rates.cacheWrite) });
  }
  if (rates.cacheRead != null) {
    rows.push({ label: 'Cache read', value: formatListPriceUsd(rates.cacheRead) });
  }
  rows.push({ label: 'Output', value: formatListPriceUsd(rates.output) });
  return { header: 'USD per 1M tokens', rows };
}

/**
 * Cursor list prices for UI tooltips, or null when the model is not in the table.
 * @returns {{ header: string, rows: { label: string, value: string }[] }|null}
 */
export function describeAgentModelPricing(modelId, modelParams) {
  return describeRatesPricing(lookupAgentModelPricing(modelId, modelParams));
}

/** @param {Record<string, number>} turnUsage @param {ReturnType<typeof rates>} priceRates */
export function estimateCostUsdFromRates(turnUsage, priceRates) {
  if (!priceRates || !turnUsage) return 0;
  let cost = 0;
  cost += ((turnUsage.input_tokens ?? 0) * priceRates.input) / M;
  if (priceRates.cacheWrite != null) {
    cost += ((turnUsage.cache_write_tokens ?? 0) * priceRates.cacheWrite) / M;
  }
  if (priceRates.cacheRead != null) {
    cost += ((turnUsage.cache_read_tokens ?? 0) * priceRates.cacheRead) / M;
  }
  // Reasoning tokens are a subset of output in the Cursor SDK; do not bill separately.
  cost += ((turnUsage.output_tokens ?? 0) * priceRates.output) / M;
  return cost;
}

/**
 * @returns {number|null} Turn cost in USD, or null when the model is not in the pricing table.
 */
export function estimateAgentTurnCostUsd(turnUsage, modelId, modelParams) {
  const priceRates = lookupAgentModelPricing(modelId, modelParams);
  if (!priceRates) return null;
  return estimateCostUsdFromRates(turnUsage, priceRates);
}

/** @deprecated use describeAgentModelPricing */
export const describeCursorModelPricing = describeAgentModelPricing;

/** @deprecated use estimateAgentTurnCostUsd */
export const estimateCursorTurnCostUsd = estimateAgentTurnCostUsd;
