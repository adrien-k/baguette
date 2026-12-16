// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const harness = vi.hoisted(() => {
  const listeners = new Map();
  const emitCalls = vi.fn();
  const push = vi.fn();
  const record = vi.fn().mockResolvedValue({});
  function on(event, fn) {
    const list = listeners.get(event) ?? [];
    list.push(fn);
    listeners.set(event, list);
  }
  function off(event, fn) {
    listeners.set(
      event,
      (listeners.get(event) ?? []).filter((item) => item !== fn)
    );
  }
  function emit(event, payload) {
    emitCalls(event, payload);
    for (const fn of listeners.get(event) ?? []) fn(payload);
  }
  return {
    on,
    off,
    emit,
    emitCalls,
    push,
    record,
    pull: vi.fn(),
    patch: vi.fn(),
    sessionGitStatus: vi.fn().mockResolvedValue({ commitsToPush: 2 }),
    listeners,
  };
});

vi.mock('../../../feathers.js', () => ({
  sessionsService: {
    on: harness.on,
    off: harness.off,
    emit: harness.emit,
    push: harness.push,
    pull: harness.pull,
    recordGitPushApprovalOutcome: harness.record,
    patch: harness.patch,
    sessionGitStatus: harness.sessionGitStatus,
  },
}));
vi.mock('../../../utils/toastError.jsx', () => ({ toastError: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { useSessionPushFlow } from '../useSessionPushFlow.js';

const session = { id: 5, repo_full_name: 'acme/widgets', auto_push: true, status: 'idle' };

function renderPushFlow() {
  return renderHook(
    () =>
      useSessionPushFlow({
        session,
        sessionId: 5,
        gitSession: session,
        repos: [{ id: 1, full_name: 'acme/widgets' }],
        routeSessionId: '5',
        isNewSessionRoute: false,
        sessionFromHook: session,
      }),
    { wrapper: makeQueryClientWrapper(createTestQueryClient()) }
  );
}

afterEach(() => {
  cleanup();
  harness.listeners.clear();
  harness.emitCalls.mockClear();
  harness.push.mockReset();
  harness.record.mockClear();
});

describe('useSessionPushFlow', () => {
  it('opens the push modal from a snake_case push:request', async () => {
    const { result } = renderPushFlow();
    act(() => {
      harness.emit('push:request', {
        session_id: 5,
        branch: 'feature',
        source_branch: 'src',
        force_mode: 'lease',
        auto_push_off: true,
        agent_request: true,
        request_id: 'r1',
        create_new_pull_request: true,
      });
    });
    expect(result.current.showPushModal).toBe(true);
    expect(result.current.pushRequest).toMatchObject({
      branch: 'feature',
      source_branch: 'src',
      force_mode: 'lease',
      auto_push_off: true,
      agent_request: true,
      request_id: 'r1',
      create_new_pull_request: true,
    });
  });

  it('ignores a push:request for another session', () => {
    const { result } = renderPushFlow();
    act(() => {
      harness.emit('push:request', { session_id: 99, branch: 'other', agent_request: true });
    });
    expect(result.current.showPushModal).toBe(false);
  });

  it('records cancellation when an agent push request is replaced or dismissed', () => {
    const { result } = renderPushFlow();
    act(() => {
      harness.emit('push:request', {
        session_id: 5,
        branch: 'feature',
        agent_request: true,
        request_id: 'r1',
      });
    });
    act(() => {
      result.current.handlePushCancel();
    });
    expect(harness.record).toHaveBeenCalledWith({
      id: 5,
      request_id: 'r1',
      outcome: 'canceled',
    });
    expect(harness.emitCalls).toHaveBeenCalledWith('push:approval-cancelled', {
      session_id: 5,
      request_id: 'r1',
    });
    expect(result.current.showPushModal).toBe(false);
  });

  it('submits push with snake_case force_mode', async () => {
    harness.push.mockResolvedValue({});
    const { result } = renderPushFlow();
    act(() => {
      harness.emit('push:request', {
        session_id: 5,
        branch: 'feature',
        agent_request: true,
        request_id: 'r1',
      });
    });
    await act(async () => {
      await result.current.handlePushConfirmed({
        force_mode: 'force',
        branch: 'feature',
        sourceBranch: 'src',
        createPr: true,
        syncPr: false,
        createNewPullRequest: true,
      });
    });
    expect(harness.push).toHaveBeenCalledWith({
      id: 5,
      force_mode: 'force',
      branch: 'feature',
      source_branch: 'src',
      createPr: true,
      syncPr: false,
      createNewPullRequest: true,
      request_id: 'r1',
    });
    await waitFor(() => expect(result.current.showPushModal).toBe(false));
  });
});
