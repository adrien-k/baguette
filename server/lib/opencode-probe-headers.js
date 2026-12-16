import { randomUUID } from 'node:crypto';

/**
 * Direct HTTP probes against OpenCode Zen/Go require a per-request session id.
 * @param {string | null | undefined} baseUrl
 * @returns {Record<string, string> | undefined}
 */
export function opencodeInferenceProbeHeaders(baseUrl) {
  if (baseUrl == null || String(baseUrl).trim() === '') return undefined;
  try {
    const host = new URL(baseUrl).hostname;
    if (host !== 'opencode.ai' && !host.endsWith('.opencode.ai')) return undefined;
  } catch {
    return undefined;
  }
  return { 'x-opencode-session': `baguette-probe-${randomUUID()}` };
}
