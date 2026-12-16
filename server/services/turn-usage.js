/**
 * Pure helpers for turning an agent SDK's usage report into one `usage` row.
 *
 * Cursor and Claude report usage *cumulatively* rather than per turn:
 *
 *  - Cursor turn tokens come from the run stream (`SDKUsageMessage`), not
 *    `agent.getUsage()` (local agents cannot report billed USD there).
 *  - The Claude SDK's `modelUsage` is "cumulative across turns in streaming-input
 *    sessions — each result carries the running total so far, so read the latest
 *    result rather than summing across results". Baguette runs
 *    `query({ prompt: channel })` with an async-iterable channel, which is
 *    streaming-input mode, so this applies to every Claude session. Cost is
 *    estimated from the token delta and the model pricing table, not from
 *    `total_cost_usd` on the SDK result.
 *
 * So a turn's own token figures are always a difference against the previous
 * snapshot. The counter also restarts from zero when a session is resumed on a
 * fresh query, which `delta()` detects and treats as a fresh start rather than a
 * negative.
 */

import { evaluateSpendBudgets } from './spend-budget.js';

/** A turn's token totals, keyed by `usage` table column name. */
export function emptyTurnUsage() {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    model: null,
  };
}

/**
 * This turn's share of a cumulative counter. A `next` below `prev` means the
 * counter restarted (a resumed session starts fresh), so all of it is new.
 */
export function delta(prev, next) {
  const from = Number(prev) || 0;
  const to = Number(next) || 0;
  return to >= from ? to - from : to;
}

/**
 * Add one Cursor `TokenUsage` payload into the accumulator. A turn can span
 * several runs — a background task schedules follow-ups, each ending with its own
 * `SDKUsageMessage` — so these accumulate rather than replace.
 *
 * The SDK docs describe `inputTokens` and `cacheReadTokens` as disjoint buckets
 * (and `totalTokens` as their sum with output/cache write). In practice the stream
 * often reports `inputTokens` on the same scale as `cacheReadTokens`, while Cursor's
 * dashboard "Input" is much smaller. We persist these raw sums here; see
 * `applyCursorUsageDerivation()` snapshots raw JSON and derives `input_tokens` /
 * `total_tokens` before insert — see `shared/cursor-token-adjustment.js`.
 */
export function addTokenUsage(acc, usage) {
  if (!usage) return acc;
  acc.input_tokens += usage.inputTokens ?? 0;
  acc.output_tokens += usage.outputTokens ?? 0;
  acc.cache_read_tokens += usage.cacheReadTokens ?? 0;
  acc.cache_write_tokens += usage.cacheWriteTokens ?? 0;
  acc.reasoning_tokens += usage.reasoningTokens ?? 0;
  // `totalTokens` excludes `reasoningTokens` (a subset of output), per the SDK.
  acc.total_tokens += usage.totalTokens ?? 0;
  return acc;
}

/**
 * Add one Pi `turn_end` / assistant message usage block. Each LLM round in a turn
 * emits its own usage; sums across the turn (unlike Cursor stream cumulative deltas).
 *
 * @param {ReturnType<typeof emptyTurnUsage>} acc
 * @param {Record<string, unknown>|null|undefined} usage
 * @param {string|null|undefined} model
 */
export function addPiTokenUsage(acc, usage, model) {
  if (!usage) return acc;
  const input = Number(usage.input) || 0;
  const output = Number(usage.output) || 0;
  const cacheRead = Number(usage.cacheRead) || 0;
  const cacheWrite = Number(usage.cacheWrite) || 0;
  const reasoning = Number(usage.reasoning) || 0;
  acc.input_tokens += input;
  acc.output_tokens += output;
  acc.cache_read_tokens += cacheRead;
  acc.cache_write_tokens += cacheWrite;
  acc.reasoning_tokens += reasoning;
  const total = Number(usage.totalTokens) || input + output + cacheRead + cacheWrite;
  acc.total_tokens += total;
  if (model) acc.model = String(model);
  return acc;
}

/**
 * Difference two cumulative `modelUsage` snapshots from the Claude SDK into this
 * turn's tokens. `model` is whichever model did the most token work this turn —
 * a turn can touch several (subagents, compaction), and the row holds one.
 *
 * `modelUsage` is the field the SDK names as correct for token accounting; the
 * sibling `usage` field covers the main agent loop only.
 */
export function diffModelUsage(prevModels = {}, nextModels = {}) {
  const turn = emptyTurnUsage();
  let topTokens = 0;

  for (const [model, next] of Object.entries(nextModels ?? {})) {
    const prev = prevModels?.[model] ?? {};
    const input = delta(prev.inputTokens, next.inputTokens);
    const output = delta(prev.outputTokens, next.outputTokens);
    const cacheRead = delta(prev.cacheReadInputTokens, next.cacheReadInputTokens);
    const cacheWrite = delta(prev.cacheCreationInputTokens, next.cacheCreationInputTokens);

    turn.input_tokens += input;
    turn.output_tokens += output;
    turn.cache_read_tokens += cacheRead;
    turn.cache_write_tokens += cacheWrite;

    // Match Cursor's `totalTokens`, which counts the tokens the model moved.
    const modelTotal = input + output + cacheRead + cacheWrite;
    turn.total_tokens += modelTotal;
    if (modelTotal > topTokens) {
      topTokens = modelTotal;
      turn.model = model;
    }
  }

  return turn;
}

/** Last alert signature per session, so identical threshold alerts are not repeated. */
const lastBudgetAlertBySession = new Map();

export function resetBudgetAlertDedupe() {
  lastBudgetAlertBySession.clear();
}

function levelRank(level) {
  if (level === 'exceeded') return 2;
  if (level === 'warning') return 1;
  return 0;
}

function scopeLevel(pct, alertPct) {
  if (pct >= 100) return 'exceeded';
  if (pct >= alertPct) return 'warning';
  return 'ok';
}

function alertSignature(payload) {
  const names = (payload.scopes || []).map((scope) => scope.scope).sort();
  return `${payload.level}:${names.join(',')}`;
}

/** @returns {boolean} true when this payload should be emitted */
function claimBudgetAlert(payload) {
  const sessionId = payload?.session_id;
  if (sessionId == null) return false;
  const signature = alertSignature(payload);
  if (lastBudgetAlertBySession.get(sessionId) === signature) return false;
  lastBudgetAlertBySession.set(sessionId, signature);
  return true;
}

function clearBudgetAlertDedupe(sessionId) {
  lastBudgetAlertBySession.delete(sessionId);
}

/**
 * Scopes whose level rose because this turn's `costUsd` was added
 * (ok → warning, ok → exceeded, or warning → exceeded).
 */
function crossedBudgetScopes(snapshot, costUsd) {
  const alertPct = snapshot?.budget_alert_pct ?? 80;
  const cost = Number(costUsd) || 0;
  const active = [...(snapshot?.exceeded_scopes ?? []), ...(snapshot?.warnings ?? [])];
  const crossed = [];
  for (const scope of active) {
    const beforeSpent = Math.max(0, (Number(scope.spent_usd) || 0) - cost);
    const limit = Number(scope.limit_usd) || 0;
    const beforePct = limit > 0 ? (beforeSpent / limit) * 100 : 0;
    const before = scopeLevel(beforePct, alertPct);
    const after = scopeLevel(scope.pct, alertPct);
    if (levelRank(after) > levelRank(before)) crossed.push(scope);
  }
  return crossed;
}

function budgetAlertPayload(snapshot, level) {
  const scopes =
    level === 'exceeded'
      ? [...(snapshot.exceeded_scopes ?? []), ...(snapshot.warnings ?? [])]
      : [...(snapshot.warnings ?? [])];
  return {
    session_id: snapshot.session_id,
    user_id: snapshot.user_id ?? null,
    level,
    scopes,
    session_spent_usd: snapshot.session_spent_usd ?? 0,
    session_limit_usd: snapshot.session_limit_usd ?? null,
    budget_alert_pct: snapshot.budget_alert_pct ?? 80,
    code: level === 'exceeded' ? 'budget_exceeded' : 'budget_warning',
  };
}

export function emitSessionBudgetAlert(app, payload) {
  if (!claimBudgetAlert(payload)) return false;
  const sessions = app?.service?.('sessions');
  if (typeof sessions?.emit === 'function') sessions.emit('budget:alert', payload);
  return true;
}

/**
 * After a usage row is recorded, emit `budget:alert` when this turn's cost
 * crosses `budget_alert_pct` or 100%. No-cost turns and repeat levels are silent.
 */
export async function emitBudgetAlertsAfterUsage(app, { session, costUsd = 0 } = {}) {
  if (!app || !session?.id) return null;
  const db = app.get('db');
  const snapshot = await evaluateSpendBudgets(db, {
    userId: session.user_id,
    sessionId: session.id,
    loopId: session.loop_id ?? null,
  });
  snapshot.session_id = session.id;
  snapshot.user_id = session.user_id ?? null;
  const crossed = crossedBudgetScopes(snapshot, costUsd);
  if (crossed.length === 0) {
    if (!snapshot.exceeded && snapshot.warnings.length === 0) {
      clearBudgetAlertDedupe(session.id);
    }
    return null;
  }
  const level = snapshot.exceeded ? 'exceeded' : 'warning';
  const payload = budgetAlertPayload(snapshot, level);
  emitSessionBudgetAlert(app, payload);
  return payload;
}
