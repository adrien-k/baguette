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

vi.mock('../../../components/CardRepoBadge.jsx', () => ({
  default: ({ integrationId }) => <span>Integration {integrationId}</span>,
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

function StatefulRail({ initialSearch = '', hideLoops = false, hideArchived = false, ...rest }) {
  const [searchText, setSearchText] = useState(initialSearch);
  const [loopsHidden, setHideLoops] = useState(hideLoops);
  const [archivedHidden, setHideArchived] = useState(hideArchived);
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

  it('shows active filter indicator dot when a list filter is enabled', () => {
    render(<StatefulRail hideArchived />);

    expect(screen.getByTestId('param-picker-active-dot')).toBeTruthy();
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

  it('groups integration sessions under a collapsed toggle by default', () => {
    render(
      <StatefulRail
        groupIntegrations
        sidebarSessions={[
          { id: 1, label: 'Slack A', integration_id: 7 },
          { id: 2, label: 'Repo', integration_id: null },
          { id: 3, label: 'Slack B', integration_id: 7 },
        ]}
      />
    );

    const group = screen.getByTestId('session-integration-group');
    expect(group.querySelector('a')?.getAttribute('href')).toBe('/integrations/7');
    expect(group.textContent).toContain('Integration 7');
    expect(screen.getByText('Repo')).toBeTruthy();
    expect(screen.queryByText('Slack A')).toBeNull();
    expect(screen.queryByText('Slack B')).toBeNull();

    const toggle = screen.getByTestId('session-integration-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('2');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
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
