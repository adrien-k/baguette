import logger from '../logger.js';

/**
 * Turn-start watchdog.
 *
 * A turn that is dispatched (agent marked `running`) but whose SDK never produces a
 * single message row would otherwise hang forever: no terminal status is ever
 * written, the session looks live with no agent behind it, and tied-session loops
 * skip every occurrence with "Previous run was still in progress". This watchdog
 * polls the session's message rows for the turn and, if nothing at all was written
 * within the timeout, fires a stall callback so the turn can be force-failed.
 *
 * Any real turn — even a slow one — writes at least a status or assistant row within
 * the default window, so a firing watchdog reliably means the runtime never started.
 */

const DEFAULT_TURN_START_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 30 * 1000;

/** Timeout after which a turn with zero persisted rows is considered never-started. */
export function turnStartTimeoutMs() {
  const raw = Number(process.env.AGENT_TURN_START_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TURN_START_TIMEOUT_MS;
}

/**
 * Start watching a turn for first output.
 *
 * @param {import('feathers').Application} app
 * @param {object} opts
 * @param {object} opts.session - session row (id used for the message query)
 * @param {object} opts.agent - agent row (id used for the message query)
 * @param {number|null} opts.turnId - turn to watch; null disables the watchdog
 * @param {() => void|Promise<void>} opts.onStall - called once when the turn never produced a row
 * @returns {() => void} stop - idempotent cancel
 */
export function watchTurnStart(app, { session, agent, turnId, onStall }) {
  if (turnId == null || !agent?.id || !session?.id) return () => {};
  const timeoutMs = turnStartTimeoutMs();
  const startedAt = Date.now();
  const intervalMs = Math.min(POLL_INTERVAL_MS, Math.max(1000, Math.floor(timeoutMs / 4)));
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
        .first('id');
      if (row) {
        stop();
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        await onStall();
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
