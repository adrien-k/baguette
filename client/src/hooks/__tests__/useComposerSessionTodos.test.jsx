// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  todoFind: vi.fn(),
  planFind: vi.fn(),
}));

vi.mock('../../feathers.js', () => ({
  sessionTodosService: { find: mocks.todoFind },
  sessionPlansService: { find: mocks.planFind },
}));
vi.mock('../../utils/toastError.jsx', () => ({ toastError: vi.fn() }));

import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { useComposerSessionTodos } from '../useComposerSessionTodos.js';

afterEach(() => {
  cleanup();
  mocks.todoFind.mockReset();
  mocks.planFind.mockReset();
});

describe('useComposerSessionTodos', () => {
  it('filters open unattached todos from the session todo and plan queries', async () => {
    mocks.todoFind.mockResolvedValue({
      total: 2,
      data: [
        { id: 1, session_id: 5, ref: 1, sort_order: 1, status: 'pending', plan_id: null },
        { id: 2, session_id: 5, ref: 2, sort_order: 2, status: 'pending', plan_id: 9 },
      ],
    });
    mocks.planFind.mockResolvedValue({
      total: 1,
      data: [{ id: 9, session_id: 5, ref: 1, status: 'completed' }],
    });

    const { result } = renderHook(
      () => useComposerSessionTodos(5, { current_plan_id: null }, { enabled: true }),
      { wrapper: makeQueryClientWrapper(createTestQueryClient()) }
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.todos.map((todo) => todo.id)).toEqual([1]);
    expect(mocks.todoFind).toHaveBeenCalled();
    expect(mocks.planFind).toHaveBeenCalled();
  });
});
