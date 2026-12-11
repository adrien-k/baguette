import { NotFound } from 'feathers/errors';
import {
  AGENT_TURN_WAIT_TIMEOUT_MS,
  agentTurnWaitTimeoutMessage,
} from '../../shared/mcp-await-timeout.js';
import { getAgentById } from './agents-db.js';

function createTurnWaitAbortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  err.isTurnWaitAborted = true;
  return err;
}

/**
 * Poll until the agent is no longer running (or a terminal status is reached).
 * @param {import('knex').Knex} db
 * @param {number} agentId
 * @param {{
 *   timeoutMs?: number | null,
 *   intervalMs?: number,
 *   timeoutMessage?: (agent: object) => string,
 *   isDone?: (agent: object) => boolean | Promise<boolean>,
 *   signal?: AbortSignal,
 * }} opts - pass `timeoutMs: null` to wait without a limit; `timeoutMessage` customizes
 *   the timeout error text (the error carries `isTurnWaitTimeout` so callers can
 *   distinguish timeouts from other failures). `isDone` overrides the default
 *   "status is not running" check (e.g. wait for a specific message turn).
 *   `signal` aborts the wait immediately with `isTurnWaitAborted` set on the error.
 */
export async function waitForAgentTurnEnd(
  db,
  agentId,
  { timeoutMs = AGENT_TURN_WAIT_TIMEOUT_MS, intervalMs = 500, timeoutMessage, isDone, signal } = {}
) {
  const hasTimeout = timeoutMs != null && Number.isFinite(timeoutMs) && timeoutMs > 0;
  const started = Date.now();
  for (;;) {
    if (signal?.aborted) throw createTurnWaitAbortError();
    const agent = await getAgentById(db, agentId);
    if (!agent) throw new NotFound('Agent not found');
    const done = isDone ? await isDone(agent) : agent.status !== 'running';
    if (done) {
      return agent;
    }
    if (hasTimeout && Date.now() - started >= timeoutMs) {
      const message = timeoutMessage ? timeoutMessage(agent) : agentTurnWaitTimeoutMessage(agent);
      const err = new Error(message);
      err.isTurnWaitTimeout = true;
      throw err;
    }
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createTurnWaitAbortError());
        return;
      }
      let onAbort;
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, intervalMs);
      if (signal) {
        onAbort = () => {
          clearTimeout(timer);
          reject(createTurnWaitAbortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}
