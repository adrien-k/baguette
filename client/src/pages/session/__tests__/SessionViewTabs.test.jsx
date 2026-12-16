// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SessionViewTabs from '../SessionViewTabs.jsx';

afterEach(cleanup);

function renderTabs(overrides = {}) {
  return render(
    <SessionViewTabs
      isLoopsView={false}
      isSidebarOpen
      onToggleSidebar={vi.fn()}
      loopTabActive="overview"
      isNewLoopRoute={false}
      onLoopTabChange={vi.fn()}
      viewTabsScrollRef={{ current: null }}
      activeViewTabRef={{ current: null }}
      globalSessionViewDisabled={false}
      isNewSessionRoute={false}
      activeView="chat"
      onViewTabClick={vi.fn()}
      openIssuesTabCount={0}
      toggleSidePanel={vi.fn()}
      showTasks={false}
      reviewer={null}
      {...overrides}
    />
  );
}

describe('SessionViewTabs', () => {
  it('exposes session tabs and names the icon-only controls', () => {
    renderTabs();

    const tablist = screen.getByRole('tablist', { name: 'Session' });
    expect(tablist).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Issues' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('button', { name: 'Hide sidebar' }).getAttribute('type')).toBe(
      'button'
    );
    expect(screen.getByRole('button', { name: 'Show side panel' }).getAttribute('type')).toBe(
      'button'
    );
  });

  it('exposes loop tabs with the active tab selected', () => {
    renderTabs({ isLoopsView: true, loopTabActive: 'edit' });

    expect(screen.getByRole('tablist', { name: 'Loop' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Edit' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe(
      'false'
    );
  });
});
