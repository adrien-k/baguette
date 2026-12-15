// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  user: { id: 1, admin: false },
}));

vi.mock('../../../hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: mocks.user }),
}));

import IntegrationLandingBody from '../IntegrationLandingBody.jsx';

afterEach(() => {
  cleanup();
  mocks.user = { id: 1, admin: false };
});

function renderLanding(integration) {
  return render(
    <MemoryRouter>
      <IntegrationLandingBody integration={integration} />
    </MemoryRouter>
  );
}

describe('IntegrationLandingBody', () => {
  it('renders Slack copy, workspace name, and Slack settings link for admins', () => {
    mocks.user = { id: 1, admin: true };
    const { container } = renderLanding({
      id: 9,
      type: 'slack',
      name: 'Acme Slack',
      enabled: false,
      config: { team_name: 'Acme Workspace' },
    });

    expect(screen.getByRole('heading', { name: 'Acme Slack' })).toBeTruthy();
    expect(screen.getByText('Acme Workspace')).toBeTruthy();
    expect(screen.getByText(/mention the app in a Slack channel or thread/i)).toBeTruthy();
    expect(screen.getByText(/This Slack app is currently disabled/i)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Enable it in Admin → Slack' }).getAttribute('href')
    ).toBe('/admin?tab=slack');
    expect(screen.getByRole('link', { name: 'Slack settings' }).getAttribute('href')).toBe(
      '/admin?tab=slack'
    );
    expect(screen.getByRole('link', { name: 'Start a Global session' }).getAttribute('href')).toBe(
      '/global'
    );
    expect(container.querySelector('svg path')?.getAttribute('d')).toContain('M5.042');
  });

  it('hides Admin Slack settings button for non-admins', () => {
    renderLanding({
      id: 9,
      type: 'slack',
      enabled: false,
      config: {},
    });

    expect(screen.getByRole('heading', { name: 'Slack integration' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Slack settings' })).toBeNull();
    expect(screen.getByText(/Ask an admin to enable it in Admin → Slack/i)).toBeTruthy();
  });

  it('renders Telegram copy, handle link, and Telegram settings link', () => {
    const { container } = renderLanding({
      id: 7,
      type: 'telegram',
      name: 'Telegram Adrien',
      enabled: true,
      config: { bot_username: 'baguette_bot' },
    });

    expect(screen.getByRole('heading', { name: 'Telegram Adrien' })).toBeTruthy();
    const botLink = screen.getByRole('link', { name: '@baguette_bot' });
    expect(botLink.getAttribute('href')).toBe('https://t.me/baguette_bot');
    expect(screen.getByText(/message the Telegram bot in its main chat/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Telegram settings' }).getAttribute('href')).toBe(
      '/settings?tab=telegram'
    );
    expect(container.querySelector('svg path')?.getAttribute('d')).toContain('M21.944');
  });
});
