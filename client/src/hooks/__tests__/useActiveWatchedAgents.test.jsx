// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  const queue = [];
  const listActiveWatches = vi.fn(() => {
    const d = deferred();
    queue.push(d);
    return d.promise;
  });
  listActiveWatches.queue = queue;
  return { listActiveWatches };
});

vi.mock('../../feathers.js', () => ({
  agentsService: { listActiveWatches: mocks.listActiveWatches },
}));

import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { agentWatchKeys } from '../../queries/keys.js';
import { useActiveWatchedAgents } from '../useActiveWatchedAgents.js';

beforeEach(() => {
  mocks.listActiveWatches.mockClear();
  mocks.listActiveWatches.queue.length = 0;
});

afterEach(cleanup);

const WATCHES = [
  { agent_id: 9, session_id: 3, status: 'running', name: 'Worker', agent_type: 'builder' },
];

describe('useActiveWatchedAgents', () => {
  it('loads watches for the observer and refetches when the entry is invalidated', async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook((id) => useActiveWatchedAgents(id), {
      initialProps: 4,
      wrapper: makeQueryClientWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(mocks.listActiveWatches).toHaveBeenCalledWith({ observer_agent_id: 4 });

    await act(async () => {
      mocks.listActiveWatches.queue[0].resolve({ watches: WATCHES });
    });
    await waitFor(() => expect(result.current.watches).toEqual(WATCHES));

    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: agentWatchKeys.observer(4) });
    });
    await waitFor(() => expect(mocks.listActiveWatches).toHaveBeenCalledTimes(2));
    await act(async () => {
      mocks.listActiveWatches.queue[1].resolve({ watches: [] });
    });
    await waitFor(() => expect(result.current.watches).toEqual([]));
  });

  it('does not fetch when no observer is selected', () => {
    const { result } = renderHook(() => useActiveWatchedAgents(null), {
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    expect(mocks.listActiveWatches).not.toHaveBeenCalled();
    expect(result.current.watches).toEqual([]);
    expect(result.current.loading).toBe(false);
  });
});
