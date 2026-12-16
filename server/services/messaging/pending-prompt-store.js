/**
 * Bounded in-memory store for Telegram/Slack approval and ask-user prompts.
 * `resolveOnce` lets concurrent callbacks run the mutation at most once and
 * leaves the entry retryable when that mutation throws.
 */

const DEFAULT_MAX_SIZE = 500;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export function truncatePromptText(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

/**
 * @param {{ maxSize?: number, ttlMs?: number, idPrefix?: string }} [options]
 */
export function createPendingPromptStore(options = {}) {
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const idPrefix = options.idPrefix ?? '';
  /** @type {Map<string, object>} */
  const entries = new Map();
  let nextFallbackPromptId = 1;

  function prune() {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (now - entry.createdAt > ttlMs) entries.delete(key);
    }
    while (entries.size >= maxSize) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  function allocateId(explicitId) {
    prune();
    if (explicitId != null) return String(explicitId);
    const id = `${idPrefix}${nextFallbackPromptId}`;
    nextFallbackPromptId += 1;
    return id;
  }

  function reset() {
    entries.clear();
    nextFallbackPromptId = 1;
  }

  function get(id) {
    return entries.get(id);
  }

  function set(id, entry) {
    entries.set(id, entry);
    return entry;
  }

  /**
   * Run `asyncFn` at most once for a live entry.
   * Sets `resolved` only after `asyncFn` fulfills. On throw, `resolving` is
   * cleared and `resolved` stays false so a later callback can retry.
   * @param {string} id
   * @param {(entry: object) => Promise<unknown>} asyncFn
   */
  async function resolveOnce(id, asyncFn) {
    const entry = entries.get(id);
    if (!entry) return { ok: false, reason: 'missing', entry: null };
    if (entry.resolved) return { ok: false, reason: 'resolved', entry };
    if (entry.resolving) return { ok: false, reason: 'in_progress', entry };

    entry.resolving = true;
    try {
      const result = await asyncFn(entry);
      entry.resolved = true;
      return { ok: true, result, entry };
    } finally {
      entry.resolving = false;
    }
  }

  return { entries, prune, allocateId, reset, get, set, resolveOnce };
}
