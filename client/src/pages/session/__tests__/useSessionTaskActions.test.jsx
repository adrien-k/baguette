// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const harness = vi.hoisted(() => ({
  tasks: [],
  commands: [],
  create: vi.fn().mockResolvedValue({}),
  kill: vi.fn().mockResolvedValue({}),
  remove: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../../hooks/useGetTasks.js', () => ({
  useGetTasks: () => ({ tasks: harness.tasks }),
}));
vi.mock('../../../hooks/useSessionConfigCommands.js', () => ({
  useSessionConfigCommands: () => harness.commands,
}));
vi.mock('../../../feathers.js', () => ({
  tasksService: {
    create: harness.create,
    kill: harness.kill,
    remove: harness.remove,
  },
}));
vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
  toastFeathersError: vi.fn(),
}));

import { useSessionTaskActions } from '../useSessionTaskActions.js';

function Wrapper({ children }) {
  return <MemoryRouter>{children}</MemoryRouter>;
}

afterEach(() => {
  cleanup();
  harness.create.mockClear();
  harness.tasks = [];
  harness.commands = [];
});

describe('useSessionTaskActions', () => {
  it('starts a configured task for the open session', () => {
    const setShowTasks = vi.fn();
    const { result } = renderHook(
      () =>
        useSessionTaskActions({
          session: { id: 4 },
          sessionId: 4,
          gitSession: { id: 4 },
          routeSessionId: '4',
          setShowTasks,
        }),
      { wrapper: Wrapper }
    );
    act(() => {
      result.current.handleTaskStart('dev');
    });
    expect(harness.create).toHaveBeenCalledWith({ session_id: 4, task_key: 'dev' });
  });

  it('asks for confirmation before retrying a confirmed task', () => {
    harness.tasks = [{ id: 9, task_key: 'migrate', command: 'knex migrate', exit_code: 1 }];
    harness.commands = [{ label: 'migrate', confirm: true, description: 'Careful', run: 'knex' }];
    const { result } = renderHook(
      () =>
        useSessionTaskActions({
          session: { id: 4 },
          sessionId: 4,
          gitSession: { id: 4 },
          routeSessionId: '4',
          setShowTasks: vi.fn(),
        }),
      { wrapper: Wrapper }
    );
    act(() => {
      result.current.handleTaskRetry(9);
    });
    expect(result.current.pendingTaskConfirm).toMatchObject({
      taskKey: 'migrate',
      description: 'Careful',
      closeTaskLogModal: true,
    });
    expect(harness.create).not.toHaveBeenCalled();
  });

  it('deletes a task by id', () => {
    const { result } = renderHook(
      () =>
        useSessionTaskActions({
          session: { id: 4 },
          sessionId: 4,
          gitSession: { id: 4 },
          routeSessionId: '4',
          setShowTasks: vi.fn(),
        }),
      { wrapper: Wrapper }
    );
    act(() => {
      result.current.handleTaskDelete(9);
    });
    expect(harness.remove).toHaveBeenCalledWith(9);
  });
});
