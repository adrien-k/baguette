import { coerceModelParams } from '../../../shared/agent-session-defaults.js';
import {
  paramMapFromParamsArray,
  parseModelParamsJson,
} from '../../../shared/agent-model-pricing.js';
import { resolveVariantForStoredParams } from '../../../shared/model-variants.js';

/**
 * Selected reasoning effort from `model_params`.
 * @param {unknown} modelParams
 * @returns {string | undefined}
 */
export function codexReasoningEffortFromModelParams(modelParams) {
  let map = {};
  if (Array.isArray(modelParams)) {
    map = paramMapFromParamsArray(modelParams);
  } else if (typeof modelParams === 'string') {
    map = parseModelParamsJson(modelParams);
  }
  const level = map.reasoning_effort ?? map.reasoning ?? map.effort;
  return level ? String(level) : undefined;
}

/**
 * @param {{
 *   models: Array<{ id: string, variants?: Array<{ params?: object[] }> }>,
 *   modelId: string,
 *   modelParams: string | object[] | null | undefined,
 * }} input
 */
export function resolveCodexAgentModelParams({ models, modelId, modelParams }) {
  const coerced = coerceModelParams(modelParams);
  const modelObj = models.find((m) => m.id === modelId);
  const variants = modelObj?.variants ?? [];

  if (!variants.length) {
    return coerced;
  }

  const resolved = resolveVariantForStoredParams(variants, coerced, {});
  return resolved?.length ? resolved : coerced;
}
