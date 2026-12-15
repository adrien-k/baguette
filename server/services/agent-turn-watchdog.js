import logger from '../logger.js';

/**
 * Turn liveness watchdog.
 *
 * A turn that is dispatched (agent marked `running`) but whose SDK produces no
 * output would otherwise hang forever: no terminal status is ever written, the
 * session looks live with no agent behind it, and tied-session loops skip every
 * occurrence with "Previous run was still in progress". Two failure shapes
 * exist and both leave the agent stuck in `running` with `execute()` never
 * resolving:
 *
 * 1. The runtime never started (spawn hang) — not a single message row is
 *    written for the turn.
 * 2. The runtime started, wrote some rows, then stalled mid-turn (hung tool
 *    call, MCP request that never resolves, silently broken stream). The first
 *    rows disarm any start-only watchdog, yet the turn never finishes.
 *
 * This watchdog polls the session's message rows for the turn and fires a stall
 * callback in either case: when nothing at all was written within the
 * turn-start timeout, or when no *new* row appears within the inactivity
 * timeout after the last one.
 *
 * Any live turn keeps producing rows — tool calls, assistant messages, usage
 * rows — so a firing watchdog reliably means the runtime is not progressing.
 * Streaming appends patch existing rows rather than inserting new ones, so the
 * inactivity window must stay well above a single long-running tool call.
 */

const DEFAULT_TURN_START_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_TURN_INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 30 * 1000;

/** Timeout after which a turn with zero persisted rows is considered never-started. */
export function turnStartTimeoutMs() {
  const raw = Number(process.env.AGENT_TURN_START_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TURN_START_TIMEOUT_MS;
}

/**
 * Timeout after which a turn that has produced output but no *new* row is
 * considered stalled mid-turn. Long-running tools stream progress patches to
 * existing rows without inserting new ones, so keep this window generous.
 */
export function turnInactivityTimeoutMs() {
  const raw = Number(process.env.AGENT_TURN_INACTIVITY_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TURN_INACTIVITY_TIMEOUT_MS;
}

/**
 * Start watching a turn for progress.
 *
 * @param {import('feathers').Application} app
 * @param {object} opts
 * @param {object} opts.session - session row (id used for the message query)
 * @param {object} opts.agent - agent row (id used for the message query)
 * @param {number|null} opts.turnId - turn to watch; null disables the watchdog
 * @param {(stall: { kind: 'no-output' | 'inactivity' }) => void|Promise<void>} opts.onStall -
 *   called once when the turn never produced a row (`no-output`) or produced no
 *   new row within the inactivity window (`inactivity`)
 * @returns {() => void} stop - idempotent cancel
 */
export function watchTurnStart(app, { session, agent, turnId, onStall }) {
  if (turnId == null || !agent?.id || !session?.id) return () => {};
  const startTimeoutMs = turnStartTimeoutMs();
  const inactivityTimeoutMs = turnInactivityTimeoutMs();
  const startedAt = Date.now();
  // Wall-clock time when the newest message row was last observed. The watchdog
  // starts at turn start, so a pre-existing row means the runtime began writing
  // shortly before the first poll; treat that as the activity baseline.
  let lastActivityAt = startedAt;
  let lastSeenRowId = -1;
  const intervalMs = Math.min(
    POLL_INTERVAL_MS,
    Math.max(1000, Math.floor(Math.min(startTimeoutMs, inactivityTimeoutMs) / 4))
  );
  let stopped = false;
  let fired = false;
  let firing = false;

  const timer = setInterval(async () => {
    if (stopped || fired || firing) return;
    firing = true;
    try {
      const row = await app
        .get('db')('session_messages')
        .where({ session_id: session.id, agent_id: agent.id, turn_id: turnId })
        // The turn-starting user message and terminal bookkeeping rows (`turn_result`/`result`,
        // e.g. from an earlier failed forceFailStalledTurn attempt) carry the same turn_id and
        // agent_id — only runtime-produced rows count as a sign of life.
        .whereNotIn('type', ['user', 'turn_result', 'result'])
        .orderBy('id', 'desc')
        .first('id');
      let kind = null;
      if (row) {
        if (row.id > lastSeenRowId) {
          lastSeenRowId = row.id;
          lastActivityAt = Date.now();
        }
        if (Date.now() - lastActivityAt >= inactivityTimeoutMs) kind = 'inactivity';
      } else if (Date.now() - startedAt >= startTimeoutMs) {
        kind = 'no-output';
      }
      if (kind) {
        await onStall({ kind });
        fired = true;
        stop();
      }
    } catch (err) {
      // A transient DB hiccup must not fail the watchdog; retry on the next tick.
      logger.warn(
        { err: err?.message, sessionId: session.id, turnId },
        'Turn watchdog poll failed'
      );
    } finally {
      firing = false;
    }
  }, intervalMs);
  // Do not hold the event loop open for a watchdog.
  timer.unref?.();

  function stop() {
    stopped = true;
    clearInterval(timer);
  }
  return stop;
}
