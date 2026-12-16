import { Cursor } from '@cursor/sdk';

const CURSOR_TEST_TIMEOUT_MS = 20_000;

function timeoutCheck(timeoutMs) {
  return `Timed out after ${Math.round(timeoutMs / 1000)}s`;
}

function cursorModelsCheckOk(sdkModels, modelIds) {
  if (!sdkModels) return null;
  if (modelIds.length > 0) return true;
  return null;
}

function cursorModelsCheckDetail(sdkModels, modelIds) {
  if (!sdkModels) return undefined;
  if (modelIds.length === 0) return 'No models returned for this key.';
  const plural = modelIds.length === 1 ? '' : 's';
  return `${modelIds.length} model${plural} available`;
}

function withTimeout(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(timeoutCheck(timeoutMs))), timeoutMs)
    ),
  ]);
}

/**
 * Validate a Cursor API key by listing models through the Cursor SDK (the same call the
 * model list uses). No separate endpoint is needed — a successful models list proves
 * connectivity and authentication in one step.
 *
 * @param {object | null | undefined} config — decrypted agent_config (Cursor sdk)
 */
export async function runCursorConnectivityTest(config) {
  const apiKey = config?.api_key || null;
  if (!apiKey) {
    return {
      ok: false,
      models: [],
      checks: [
        {
          id: 'auth',
          label: 'Authentication',
          ok: false,
          detail: 'No Cursor API key configured',
        },
      ],
    };
  }

  const checks = [];
  let sdkModels = null;
  let errorDetail = null;
  try {
    sdkModels = await withTimeout(Cursor.models.list({ apiKey }), CURSOR_TEST_TIMEOUT_MS);
  } catch (err) {
    errorDetail = err?.message ?? 'Request failed';
  }

  const modelIds = (Array.isArray(sdkModels) ? sdkModels : [])
    .filter((m) => typeof m?.id === 'string' && m.id !== '')
    .map((m) => m.id);

  checks.push({
    id: 'auth',
    label: 'Authentication',
    ok: Boolean(sdkModels),
    detail: !sdkModels ? errorDetail : undefined,
  });
  checks.push({
    id: 'models',
    label: 'Models endpoint',
    ok: cursorModelsCheckOk(sdkModels, modelIds),
    detail: cursorModelsCheckDetail(sdkModels, modelIds),
  });

  const required = checks.filter((c) => c.ok !== null);
  return { ok: required.every((c) => c.ok), models: modelIds, checks };
}
