// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import SettingsShell from '../SettingsShell.jsx';

afterEach(() => {
  cleanup();
});

const groups = [
  {
    heading: 'Agents & Workspace',
    tabs: [{ id: 'agent', label: 'Agent' }],
  },
  {
    heading: 'Account',
    tabs: [
      { id: 'account', label: 'Account' },
      { id: 'notifications', label: 'Notifications' },
    ],
  },
];

describe('SettingsShell', () => {
  it('renders grouped headings, scope pill, and marks the active tab', () => {
    render(
      <SettingsShell
        title="Settings"
        scopeLabel="Personal"
        groups={groups}
        activeTab="account"
        onTabChange={() => {}}
      >
        <p>Tab body</p>
      </SettingsShell>
    );

    expect(screen.getByText('Personal')).toBeTruthy();
    expect(screen.getAllByText('Agents & Workspace').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Account' })[0].getAttribute('aria-current')).toBe(
      'page'
    );
    expect(screen.getByText('Tab body')).toBeTruthy();
  });

  it('calls onTabChange with the tab id from the sidebar', () => {
    const onTabChange = vi.fn();
    render(
      <SettingsShell
        title="Settings"
        scopeLabel="Personal"
        groups={groups}
        activeTab="agent"
        onTabChange={onTabChange}
      />
    );

    const sidebar = screen.getByRole('navigation', { name: 'Settings sections' });
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Notifications' }));
    expect(onTabChange).toHaveBeenCalledWith('notifications');
  });

  it('picks a section from the mobile menu', () => {
    const onTabChange = vi.fn();
    render(
      <SettingsShell
        title="Settings"
        scopeLabel="Personal"
        groups={groups}
        activeTab="agent"
        onTabChange={onTabChange}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Settings section' }));
    fireEvent.click(screen.getByRole('option', { name: 'Notifications' }));
    expect(onTabChange).toHaveBeenCalledWith('notifications');
  });
});
