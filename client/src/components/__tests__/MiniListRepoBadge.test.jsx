// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  selectedRepo: 'acme/web',
  repos: [{ id: 10, full_name: 'acme/web' }],
  integrations: [{ id: 7, type: 'telegram', name: 'Telegram Adrien', enabled: true }],
  currentUser: { id: 1, username: 'adrien' },
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  ALL_REPOS: '__all__',
  GLOBAL_SCOPE: '__global__',
  SHARED_SCOPE: '__shared__',
  useRepoContext: () => ({
    repos: mocks.repos,
    selectedRepo: mocks.selectedRepo,
    setSelectedRepo: vi.fn(),
    uniqueLabel: (name) => name,
  }),
}));

vi.mock('../../context/IntegrationsContext.jsx', () => ({
  useIntegrationsContext: () => ({
    integrations: mocks.integrations,
    loading: false,
    refetch: vi.fn(),
    getIntegrationById: (id) =>
      mocks.integrations.find((item) => String(item.id) === String(id)) ?? null,
  }),
}));

vi.mock('../../context/CurrentUserContext.jsx', () => ({
  useCurrentUser: () => ({ currentUser: mocks.currentUser }),
}));

vi.mock('../../context/AgentConfigContext.jsx', () => ({
  useAgentConfigContext: () => ({
    configs: [],
    sdkMetas: {},
    loading: false,
    refetch: vi.fn(),
    getConfig: () => null,
    getSdkMeta: () => null,
    ensureModels: vi.fn(),
    getModels: () => [],
    modelsStatus: () => 'idle',
  }),
}));

import MiniSessionEntry from '../MiniSessionEntry.jsx';
import MiniLoopEntry from '../MiniLoopEntry.jsx';

beforeEach(() => {
  mocks.selectedRepo = 'acme/web';
});

afterEach(() => {
  cleanup();
});

describe('MiniSessionEntry and MiniLoopEntry repo label visibility', () => {
  it('shows the repo label on MiniSessionEntry even when a single repo is selected', () => {
    render(
      <MemoryRouter initialEntries={['/repos/10']}>
        <MiniSessionEntry
          session={{
            id: 42,
            label: 'Fix login',
            repo_id: 10,
            repo_full_name: 'acme/web',
            user_id: 1,
            status: 'completed',
          }}
          currentId={null}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('acme/web')).toBeTruthy();
    expect(screen.getByTestId('session-id-label').textContent).toBe('#42');
  });

  it('shows the repo label on MiniLoopEntry even when a single repo is selected', () => {
    render(
      <MemoryRouter initialEntries={['/repos/10/loops']}>
        <MiniLoopEntry
          loop={{
            id: 5,
            name: 'Nightly triage',
            repo_full_name: 'acme/web',
            is_global: false,
            enabled: true,
            user_id: 1,
            schedule_type: 'daily',
            time_of_day: '02:00',
          }}
          currentLoopId={null}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('acme/web')).toBeTruthy();
  });

  it('keeps integration icon on global route for Telegram sessions', () => {
    mocks.selectedRepo = '__global__';
    render(
      <MemoryRouter initialEntries={['/global']}>
        <MiniSessionEntry
          session={{
            id: 99,
            label: 'Telegram chat',
            repo_id: null,
            repo_full_name: null,
            is_global: true,
            integration_id: 7,
            user_id: 1,
            status: 'completed',
          }}
          currentId={null}
        />
      </MemoryRouter>
    );

    expect(screen.getByTestId('session-integration-icon')).toBeTruthy();
  });

  it('hides per-row integration badge when the session is in an integration group', () => {
    mocks.selectedRepo = '__all__';
    render(
      <MemoryRouter initialEntries={['/']}>
        <MiniSessionEntry
          session={{
            id: 99,
            label: 'Telegram chat',
            repo_id: null,
            repo_full_name: null,
            is_global: true,
            integration_id: 7,
            user_id: 1,
            status: 'completed',
          }}
          currentId={null}
          inIntegrationGroup
        />
      </MemoryRouter>
    );

    expect(screen.queryByTestId('session-integration-icon')).toBeNull();
    expect(screen.queryByText('Telegram Adrien')).toBeNull();
    expect(screen.getByTestId('session-id-label').textContent).toBe('#99');
  });

  it('shows agent toggle on desktop for unselected sessions and expands/collapses on click', () => {
    render(
      <MemoryRouter initialEntries={['/repos/10']}>
        <MiniSessionEntry
          session={{
            id: 42,
            label: 'Fix login',
            repo_id: 10,
            repo_full_name: 'acme/web',
            user_id: 1,
            status: 'completed',
            agents: [{ id: 101, agent_type: 'builder', name: 'Builder', status: 'completed' }],
          }}
          currentId={null}
          isMobileList={false}
        />
      </MemoryRouter>
    );

    const toggle = screen.getByTestId('session-agents-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('session-agent-tree')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('session-agent-tree')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('session-agent-tree')).toBeNull();
  });

  it('defaults selected desktop session agent tree to expanded and allows collapsing', () => {
    render(
      <MemoryRouter initialEntries={['/repos/10/sessions/42']}>
        <MiniSessionEntry
          session={{
            id: 42,
            label: 'Fix login',
            repo_id: 10,
            repo_full_name: 'acme/web',
            user_id: 1,
            status: 'completed',
            agents: [{ id: 101, agent_type: 'builder', name: 'Builder', status: 'completed' }],
          }}
          currentId={42}
          isMobileList={false}
        />
      </MemoryRouter>
    );

    const toggle = screen.getByTestId('session-agents-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('session-agent-tree')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('session-agent-tree')).toBeNull();
  });
});
