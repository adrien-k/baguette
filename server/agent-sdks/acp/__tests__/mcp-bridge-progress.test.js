import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ACP_MCP_PROGRESS_KEEPALIVE_MS,
  withAcpMcpProgressKeepalive,
} from '../mcp-bridge-progress.ts';

describe('withAcpMcpProgressKeepalive', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the handler without keepalive when progressToken is absent', async () => {
    const handler = vi.fn(async () => 'ok');
    const sendNotification = vi.fn();
    await expect(
      withAcpMcpProgressKeepalive(
        { signal: new AbortController().signal, sendNotification },
        handler
      )
    ).resolves.toBe('ok');
    expect(handler).toHaveBeenCalledOnce();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('sends strictly increasing progress notifications while the handler runs', async () => {
    vi.useFakeTimers();
    const sendNotification = vi.fn().mockResolvedValue(undefined);
    const ac = new AbortController();
    let resolveRun;
    const run = new Promise((resolve) => {
      resolveRun = resolve;
    });

    const pending = withAcpMcpProgressKeepalive(
      {
        signal: ac.signal,
        sendNotification,
        _meta: { progressToken: 'tok-1' },
      },
      async () => run
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification.mock.calls[0][0].params.progress).toBe(0);

    await vi.advanceTimersByTimeAsync(ACP_MCP_PROGRESS_KEEPALIVE_MS);
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(sendNotification.mock.calls[1][0].params.progress).toBe(1);

    resolveRun('done');
    await expect(pending).resolves.toBe('done');

    await vi.advanceTimersByTimeAsync(ACP_MCP_PROGRESS_KEEPALIVE_MS * 2);
    expect(sendNotification).toHaveBeenCalledTimes(2);
  });
});
