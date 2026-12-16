// @vitest-environment jsdom
import { useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ALL_REPOS } from '@baguette/shared/session-scope.js';
import { useSessionUrlSync } from '../useSessionUrlSync.js';

function Probe() {
  const location = useLocation();
  const [showTasks, setShowTasks] = useState(false);
  const sync = useSessionUrlSync({
    pathname: location.pathname,
    repos: [],
    selectedRepo: ALL_REPOS,
    setSelectedRepo: () => {},
    isNewSessionRoute: false,
    fromAllSessions: true,
    fromSharedWithMe: false,
    sessionFromHook: null,
    session: { id: 5 },
    sessionLoading: false,
    sessionId: 5,
    agentsForChat: [{ id: 9, agent_type: 'builder', is_primary: true, name: 'Builder' }],
    primaryBuilder: { id: 9, agent_type: 'builder' },
    primaryBuilderForChat: { id: 9, agent_type: 'builder' },
    isMdUp: true,
    showTasks,
    setShowTasks,
    isSidePanelOpen: false,
    routeSessionId: '5',
  });
  return (
    <>
      <div data-testid="search">{location.search}</div>
      <div data-testid="tasks">{showTasks ? 'open' : 'closed'}</div>
      <div data-testid="view">{sync.activeView}</div>
      <button type="button" onClick={() => sync.selectAgent({ id: 9 })}>
        select
      </button>
    </>
  );
}

describe('useSessionUrlSync', () => {
  afterEach(() => {
    cleanup();
  });
  it('rewrites the legacy logs view into the logs side panel', async () => {
    render(
      <MemoryRouter initialEntries={['/sessions/5?view=logs']}>
        <Probe />
      </MemoryRouter>
    );
    expect(screen.getByTestId('view').textContent).toBe('chat');
    await waitFor(() => {
      expect(screen.getByTestId('search').textContent).toContain('panel=logs');
    });
    expect(screen.getByTestId('search').textContent).not.toContain('view=');
    expect(screen.getByTestId('tasks').textContent).toBe('open');
  });

  it('selects an agent in the chat view', async () => {
    render(
      <MemoryRouter initialEntries={['/sessions/5']}>
        <Probe />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'select' }));
    await waitFor(() => {
      expect(screen.getByTestId('search').textContent).toContain('agent=9');
    });
    expect(screen.getByTestId('search').textContent).toContain('view=chat');
  });
});
