// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const harness = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock('../../../hooks/useGetLoops.js', () => ({
  useGetLoops: () => ({ loops: [], loaded: true, reload: vi.fn() }),
}));
vi.mock('../../../hooks/useLoopWorkspace.js', () => ({
  useLoopWorkspace: () => ({ activeTab: 'overview', loop: null, loopNotFound: false }),
}));
vi.mock('../../../feathers.js', () => ({
  sessionsService: { create: harness.create },
}));

import { useSessionCreationHandler } from '../useSessionCreationHandler.js';

afterEach(() => {
  cleanup();
  harness.create.mockReset();
});

function renderCreation(navigate) {
  return renderHook(() =>
    useSessionCreationHandler({
      isLoopsView: false,
      selectedRepo: null,
      listScope: 'mine',
      fromSharedWithMe: false,
      isNewLoopRoute: false,
      isNewSessionRoute: true,
      pathname: '/',
      fromAllSessions: true,
      isGlobalSessionsRoute: false,
      repos: [],
      session: null,
      navigate,
      sessionUrl: (id) => `/sessions/${id}`,
      sessionNewUrl: () => '/sessions/new',
      loopNewUrl: () => '/loops/new',
      routeSessionId: 'new',
    })
  );
}

describe('useSessionCreationHandler', () => {
  it('creates a global session and navigates to it', async () => {
    harness.create.mockResolvedValue({ id: 12 });
    const navigate = vi.fn();
    const { result } = renderCreation(navigate);
    let ok = false;
    await act(async () => {
      ok = await result.current.handleCreateSession({
        isGlobal: true,
        initialPrompt: 'hello',
      });
    });
    expect(ok).toBe(true);
    expect(harness.create).toHaveBeenCalledWith({
      is_global: true,
      initial_prompt: 'hello',
    });
    expect(navigate).toHaveBeenCalledWith('/sessions/12');
    expect(result.current.creatingSession).toBe(false);
  });

  it('clears the create error and opens the new-session route', () => {
    const navigate = vi.fn();
    const { result } = renderCreation(navigate);
    act(() => {
      result.current.openNewSession();
    });
    expect(navigate).toHaveBeenCalledWith('/sessions/new');
  });
});
