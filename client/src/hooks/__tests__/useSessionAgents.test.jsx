// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
}));

vi.mock('../../feathers.js', () => ({
  agentsService: {
    find: mocks.find,
    on: vi.fn(),
    off: vi.fn(),
  },
}));

vi.mock('../../utils/toastError.jsx', () => ({
  toastFeathersError: vi.fn(),
}));

import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { useSessionAgents } from '../useSessionAgents.js';

function row(id, fields = {}) {
  return {
    id,
    ref: id,
    session_id: 7,
    name: `Agent ${id}`,
    agent_type: 'subagent',
    is_primary: 0,
    status: 'stopped',
    ...fields,
  };
}

afterEach(() => {
  cleanup();
  mocks.find.mockReset();
});

describe('useSessionAgents', () => {
  it('loads agents past the first hundred so the primary builder stays openable', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) =>
      row(i + 1, i === 0 ? { agent_type: 'builder', is_primary: 1, name: 'Builder' } : {})
    );
    const page2 = [row(101, { name: 'Latest subagent' })];
    mocks.find.mockImplementation(async ({ query }) => {
      if (query.$skip === 100) return { total: 101, data: page2 };
      return { total: 101, data: page1 };
    });

    const { result } = renderHook(() => useSessionAgents(7), {
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.agents).toHaveLength(101);
    expect(result.current.primaryBuilder).toMatchObject({ id: 1, name: 'Builder' });
    expect(result.current.agents.some((agent) => agent.id === 101)).toBe(true);
    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ session_id: 7, $sort: { ref: 1 }, $skip: 100 }),
      })
    );
  });
});
