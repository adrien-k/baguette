// @vitest-environment jsdom
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../components/MiniSessionEntry.jsx', () => ({
  default: ({ session }) => (
    <div data-testid="mini-session-entry" data-session-id={session.id}>
      {session.label}
    </div>
  ),
}));

vi.mock('../../../context/IntegrationsContext.jsx', () => ({
  useIntegrationsContext: () => ({
    integrations: [{ id: 7, type: 'slack', name: 'Integration 7', enabled: true }],
    loading: false,
    refetch: vi.fn(),
    getIntegrationById: (id) =>
      String(id) === '7' ? { id: 7, type: 'slack', name: 'Integration 7', enabled: true } : null,
  }),
}));

import SessionListRail from '../SessionListRail.jsx';

afterEach(cleanup);

function makeProps(overrides = {}) {
  return {
    homeUrl: '/',
    loopsHomeUrl: '/loops',
    isLoopsView: false,
    isIntegrationRoute: false,
    highlightNewCreate: false,
    onNewLoop: vi.fn(),
    onNewSession: vi.fn(),
    loopsLoaded: true,
    loops: [],
    sidebarSessions: [],
    hasMoreSessions: false,
    sessionsLength: 0,
    onLoadMoreSessions: vi.fn(),
    isSidebarOpen: true,
    sessionsSidebarWidth: 360,
    isSidebarOpenForResize: false,
    ...overrides,
  };
}

function StatefulRail({
  initialSearch = '',
  hideLoops = false,
  hideArchived = false,
  hideBots = false,
  ...rest
}) {
  const [searchText, setSearchText] = useState(initialSearch);
  const [loopsHidden, setHideLoops] = useState(hideLoops);
  const [archivedHidden, setHideArchived] = useState(hideArchived);
  const [botsHidden, setHideBots] = useState(hideBots);
  return (
    <MemoryRouter>
      <SessionListRail
        {...makeProps({
          sessionListFilters: {
            searchText,
            setSearchText,
            hideLoops: loopsHidden,
            setHideLoops,
            hideArchived: archivedHidden,
            setHideArchived,
            hideBots: botsHidden,
            setHideBots,
          },
          ...rest,
        })}
      />
    </MemoryRouter>
  );
}

describe('SessionListRail', () => {
  it('renders single-row header with collapsed search by default on Sessions view', () => {
    const onNewSession = vi.fn();
    render(<StatefulRail onNewSession={onNewSession} />);

    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Loops' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'Search sessions by name' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search sessions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Session list filters' })).toBeTruthy();
    expect(screen.queryByTestId('param-picker-active-dot')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it('expands search on toggle, clears on first Escape, and closes on second Escape', () => {
    render(<StatefulRail />);

    const searchToggle = screen.getByRole('button', { name: 'Search sessions' });
    fireEvent.click(searchToggle);

    const input = screen.getByRole('textbox', { name: 'Search sessions by name' });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'billing' } });
    expect(input.value).toBe('billing');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');
    expect(screen.getByRole('textbox', { name: 'Search sessions by name' })).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Search sessions by name' })).toBeNull();
  });

  it('keeps search visible when a query is present and clears+closes via header toggle', () => {
    render(<StatefulRail initialSearch="auth" />);

    const input = screen.getByRole('textbox', { name: 'Search sessions by name' });
    expect(input.value).toBe('auth');

    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }));
    expect(screen.queryByRole('textbox', { name: 'Search sessions by name' })).toBeNull();
  });

  it('shows active filter indicator dot when a list filter is enabled and lets user reset filters', () => {
    render(<StatefulRail hideBots />);

    expect(screen.getByTestId('param-picker-active-dot')).toBeTruthy();
    expect(screen.getByText('No sessions match the active filters.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.queryByTestId('param-picker-active-dot')).toBeNull();
  });

  it('renders New loop action without search/filters on Loops view', () => {
    const onNewLoop = vi.fn();
    render(<StatefulRail isLoopsView onNewLoop={onNewLoop} />);

    expect(screen.getByRole('tab', { name: 'Loops' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Search sessions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Session list filters' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New loop' }));
    expect(onNewLoop).toHaveBeenCalledTimes(1);
  });

  it('groups integration sessions under an inline expandable bot row with preview, status, and unread rollup', () => {
    render(
      <StatefulRail
        groupIntegrations
        sidebarSessions={[
          {
            id: 1,
            label: 'Slack A',
            integration_id: 7,
            status: 'running',
            agents: [{ id: 101, status: 'running' }],
            last_activity_at: '2026-12-17T12:00:00Z',
            last_viewed_at: '2026-12-17T11:00:00Z',
          },
          { id: 2, label: 'Repo', integration_id: null },
          { id: 3, label: 'Slack B', integration_id: 7, status: 'completed' },
        ]}
      />
    );

    const group = screen.getByTestId('session-integration-group');
    expect(group.querySelector('a')).toBeNull();
    expect(group.textContent).toContain('Integration 7');
    expect(screen.getByTestId('integration-group-preview').textContent).toBe('Slack A');
    expect(screen.getByTestId('integration-group-unread')).toBeTruthy();
    expect(screen.getByTestId('integration-group-status').getAttribute('data-status')).toBe(
      'running'
    );
    expect(screen.getByText('Repo')).toBeTruthy();
    expect(screen.queryByTestId('session-integration-children')).toBeNull();

    const toggle = screen.getByTestId('session-integration-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('2');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('session-integration-children')).toBeTruthy();
    expect(screen.queryByTestId('integration-group-preview')).toBeNull();
    expect(screen.getByText('Slack A')).toBeTruthy();
    expect(screen.getByText('Slack B')).toBeTruthy();
  });

  it('auto-expands integration groups when search is active', () => {
    render(
      <StatefulRail
        groupIntegrations
        sessionListSearchQ="Slack"
        sidebarSessions={[
          { id: 1, label: 'Slack A', integration_id: 7 },
          { id: 3, label: 'Slack B', integration_id: 7 },
        ]}
      />
    );

    expect(screen.getByTestId('session-integration-toggle').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getByText('Slack A')).toBeTruthy();
    expect(screen.getByText('Slack B')).toBeTruthy();
  });

  it('auto-expands an integration group when the current session belongs to it', () => {
    render(
      <StatefulRail
        groupIntegrations
        routeSessionId={3}
        sidebarSessions={[
          { id: 1, label: 'Slack A', integration_id: 7 },
          { id: 2, label: 'Repo', integration_id: null },
          { id: 3, label: 'Slack B', integration_id: 7 },
        ]}
      />
    );

    expect(screen.getByTestId('session-integration-toggle').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getByText('Slack A')).toBeTruthy();
    expect(screen.getByText('Slack B')).toBeTruthy();
  });

  it('omits Loops tab and action toolbar on integration routes', () => {
    render(<StatefulRail isIntegrationRoute />);

    expect(screen.getByRole('tab', { name: 'Sessions' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Loops' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New session' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Search sessions' })).toBeNull();
  });
});
