import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  watchTurnStart,
  turnStartTimeoutMs,
  turnInactivityTimeoutMs,
} from '../agent-turn-watchdog.js';

/**
 * Minimal Feathers-like app with a stub db. `rows` is either an array of rows already
 * matching the poll's where clause (session/agent/turn), or a function returning it;
 * `whereNotIn` is applied like the real query before `first` (newest row by id).
 */
function makeApp(rows) {
  return {
    get: (key) =>
      key === 'db'
        ? (table) => ({
            where: () => ({
              whereNotIn: (column, values) => ({
                orderBy: () => ({
                  first: async () => {
                    if (table !== 'session_messages') return null;
                    const list = typeof rows === 'function' ? rows() : rows;
                    const matching = (list ?? [])
                      .filter((row) => !values.includes(row[column]))
                      .sort((a, b) => b.id - a.id);
                    return matching[0] ?? null;
                  },
                }),
              }),
            }),
          })
        : undefined,
  };
}

describe('watchTurnStart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing when turnId is null', async () => {
    const onStall = vi.fn();
    const stop = watchTurnStart(makeApp([]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: null,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() * 2);
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });

  it('does nothing when the agent or session is missing', async () => {
    const onStall = vi.fn();
    const stop = watchTurnStart(makeApp([]), {
      session: { id: 1 },
      agent: null,
      turnId: 1,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() * 2);
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });

  it('fires onStall when no message row appears within the timeout', async () => {
    const onStall = vi.fn().mockResolvedValue(undefined);
    const stop = watchTurnStart(makeApp([]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: 42,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() + 1000);
    expect(onStall).toHaveBeenCalledTimes(1);
    stop();
  });

  it('fires when only the turn-starting user message exists for the turn', async () => {
    // The triggering user row itself carries (session_id, agent_id, turn_id); it must not
    // count as runtime output, or the watchdog could never fire in production.
    const onStall = vi.fn().mockResolvedValue(undefined);
    const stop = watchTurnStart(makeApp([{ id: 1, type: 'user' }]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: 42,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() + 1000);
    expect(onStall).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not fire the start timeout once the turn has written a message row', async () => {
    const onStall = vi.fn();
    const stop = watchTurnStart(
      makeApp([
        { id: 1, type: 'user' },
        { id: 2, type: 'assistant' },
      ]),
      {
        session: { id: 1 },
        agent: { id: 1 },
        turnId: 7,
        onStall,
      }
    );
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() * 2);
    expect(onStall).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'no-output' }));
    stop();
  });

  it('fires kind inactivity when a row exists but no new row appears within the inactivity window', async () => {
    const onStall = vi.fn().mockResolvedValue(undefined);
    const stop = watchTurnStart(makeApp([{ id: 2, type: 'assistant' }]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: 7,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnInactivityTimeoutMs() + 60_000);
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(onStall).toHaveBeenCalledWith({ kind: 'inactivity' });
    stop();
  });

  it('never fires inactivity while new rows keep appearing', async () => {
    let nextId = 2;
    const rows = [{ id: 1, type: 'assistant' }];
    const onStall = vi.fn().mockResolvedValue(undefined);
    const stop = watchTurnStart(
      makeApp(() => rows),
      {
        session: { id: 1 },
        agent: { id: 1 },
        turnId: 7,
        onStall,
      }
    );
    // Keep producing a new row shortly before each inactivity deadline.
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(turnInactivityTimeoutMs() - 60_000);
      rows.push({ id: nextId++, type: 'assistant' });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });

  it('keeps watching while the row has not landed yet, then stops after it does', async () => {
    let rows = [];
    const onStall = vi.fn().mockResolvedValue(undefined);
    const stop = watchTurnStart(
      makeApp(() => rows),
      {
        session: { id: 1 },
        agent: { id: 1 },
        turnId: 7,
        onStall,
      }
    );
    // Halfway to the timeout the agent row appears; the watchdog must not fire afterwards.
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() / 2);
    rows = [{ id: 1, type: 'assistant' }];
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() * 2);
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });

  it('stop() is idempotent and prevents later stalls', async () => {
    const onStall = vi.fn();
    const stop = watchTurnStart(makeApp([]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: 1,
      onStall,
    });
    stop();
    stop();
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() * 2);
    expect(onStall).not.toHaveBeenCalled();
  });

  it('retries onStall on the next poll if terminalization fails, then stops once it succeeds', async () => {
    const onStall = vi
      .fn()
      .mockRejectedValueOnce(new Error('db busy'))
      .mockResolvedValueOnce(undefined);
    const stop = watchTurnStart(makeApp([]), {
      session: { id: 1 },
      agent: { id: 1 },
      turnId: 42,
      onStall,
    });
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() + 35_000);
    expect(onStall).toHaveBeenCalledTimes(2);
    // Once onStall succeeds, no further retries happen.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onStall).toHaveBeenCalledTimes(2);
    stop();
  });

  it('ignores turn_result rows written by a failed terminalize attempt and still retries onStall', async () => {
    const rows = [{ id: 1, type: 'user' }];
    const onStall = vi
      .fn()
      .mockImplementationOnce(async () => {
        rows.push({ id: 99, type: 'turn_result' });
        throw new Error('patch failed');
      })
      .mockResolvedValueOnce(undefined);
    const stop = watchTurnStart(
      makeApp(() => rows),
      {
        session: { id: 1 },
        agent: { id: 1 },
        turnId: 42,
        onStall,
      }
    );
    await vi.advanceTimersByTimeAsync(turnStartTimeoutMs() + 35_000);
    expect(onStall).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onStall).toHaveBeenCalledTimes(2);
    stop();
  });
});
