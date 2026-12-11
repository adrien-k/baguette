import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  MCP_AWAIT_TIMEOUT_MS,
  agentTurnWaitTimeoutMessage,
} from '../../../shared/mcp-await-timeout.js';
import { waitForAgentTurnEnd } from '../wait-for-agent-turn.js';

vi.mock('../agents-db.js', () => ({
  getAgentById: vi.fn(),
}));

import { getAgentById } from '../agents-db.js';

describe('waitForAgentTurnEnd', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAgentById.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns when the agent leaves running with timeoutMs null', async () => {
    getAgentById
      .mockResolvedValueOnce({ id: 1, status: 'running' })
      .mockResolvedValueOnce({ id: 1, status: 'completed' });

    const promise = waitForAgentTurnEnd({}, 1, { timeoutMs: null, intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    const agent = await promise;
    expect(agent.status).toBe('completed');
  });

  it('throws a steering message when timeoutMs is exceeded', async () => {
    getAgentById.mockResolvedValue({ id: 7, ref: 3, status: 'running' });

    const promise = waitForAgentTurnEnd({}, 7, { timeoutMs: 250, intervalMs: 100 });
    const assertion = expect(promise).rejects.toThrow(
      agentTurnWaitTimeoutMessage({ id: 7, ref: 3 })
    );
    await vi.advanceTimersByTimeAsync(300);
    await assertion;
  });

  it('aborts immediately when signal is aborted while waiting', async () => {
    getAgentById.mockResolvedValue({ id: 7, ref: 3, status: 'running' });
    const controller = new AbortController();

    const promise = waitForAgentTurnEnd({}, 7, {
      timeoutMs: 60_000,
      intervalMs: 10_000,
      signal: controller.signal,
    });
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'AbortError',
      isTurnWaitAborted: true,
    });
    await Promise.resolve();
    controller.abort();
    await assertion;
  });

  it('defaults to the MCP await timeout cap (30 minutes)', () => {
    expect(MCP_AWAIT_TIMEOUT_MS).toBe(1_800_000);
  });
});
