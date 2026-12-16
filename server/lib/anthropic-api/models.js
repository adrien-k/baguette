import { anthropicApiRequest } from './client.js';
import { claudeCodeModelDisplayName } from '../../../shared/claude-code-model-display.js';
import { attachClaudeModelVariants } from '../../../shared/claude-model-variants.js';

const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * @param {{ baseUrl: string, apiKey?: string | null, authToken?: string | null }} config
 * @param {{ limit?: number, signal?: AbortSignal, extraHeaders?: Record<string, string> }} [options]
 * @returns {Promise<Array<{ id: string, display_name: string, description: string | null }>>}
 */
export async function listAnthropicApiModels(config, options = {}) {
  const limit = options.limit ?? 100;
  const signal = options.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const { data, error, response } = await anthropicApiRequest(config, 'GET', '/v1/models', {
    query: { limit },
    signal,
    extraHeaders: options.extraHeaders,
  });
  if (error || !response?.ok) {
    const status = response?.status ?? 'unknown';
    const detail =
      typeof error === 'object' && error && 'message' in error
        ? String(error.message)
        : JSON.stringify(error ?? {}).slice(0, 200);
    const err = new Error(`Gateway model list failed (HTTP ${status}): ${detail}`);
    if (typeof response?.status === 'number') err.status = response.status;
    err.apiError = error;
    throw err;
  }
  const rows = Array.isArray(data?.data) ? data.data : [];
  const models = rows
    .map((m) => {
      const id = m.id ?? m.name;
      const rawName = m.display_name ?? m.name ?? id;
      const display_name = claudeCodeModelDisplayName({
        displayName: rawName,
        description: m.description ?? null,
        resolvedModel: id,
        value: id,
      });
      return attachClaudeModelVariants({
        id,
        display_name: display_name || rawName,
        description: m.description ?? null,
      });
    })
    .filter((m) => typeof m.id === 'string' && m.id);
  if (!models.length) throw new Error('Gateway returned no models');
  return models;
}

/**
 * @param {{ baseUrl: string, apiKey?: string | null, authToken?: string | null }} config
 * @param {{ model: string, signal?: AbortSignal, extraHeaders?: Record<string, string> }} body
 */
export async function probeAnthropicMessages(config, { model, signal, extraHeaders }) {
  return anthropicApiRequest(config, 'POST', '/v1/messages', {
    body: {
      model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }],
    },
    signal: signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    extraHeaders,
  });
}
