// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ALL_REPOS, integrationScope } from '@baguette/shared/session-scope.js';

const mocks = vi.hoisted(() => ({
  selectedRepo: '__all__',
  setSelectedRepo: vi.fn(),
  repos: [{ id: 10, full_name: 'acme/web' }],
  integrations: [
    { id: 7, type: 'telegram', name: 'Telegram Adrien', enabled: true },
    { id: 8, type: 'telegram', name: 'Ops Bot', enabled: true },
    { id: 9, type: 'slack', enabled: true },
  ],
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  ALL_REPOS: '__all__',
  GLOBAL_SCOPE: '__global__',
  SHARED_SCOPE: '__shared__',
  useRepoContext: () => ({
    repos: mocks.repos,
    selectedRepo: mocks.selectedRepo,
    setSelectedRepo: mocks.setSelectedRepo,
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

import RepoPicker from '../RepoPicker.jsx';
import CardRepoBadge from '../CardRepoBadge.jsx';

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="pathname">{pathname}</div>;
}

beforeEach(() => {
  mocks.selectedRepo = ALL_REPOS;
  mocks.setSelectedRepo.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('RepoPicker integration scope', () => {
  it('lists Integrations section and navigates to /integrations/:id on select', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <RepoPicker />
        <LocationProbe />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: 'All sessions' });
    fireEvent.click(trigger);

    expect(screen.getByText('Integrations')).toBeTruthy();
    const telegramOption = screen.getByRole('button', { name: 'Telegram Adrien' });
    fireEvent.click(telegramOption);

    expect(mocks.setSelectedRepo).toHaveBeenCalledWith(integrationScope(7));
    expect(screen.getByTestId('pathname').textContent).toBe('/integrations/7');
  });

  it('shows selected integration name on the trigger button', () => {
    mocks.selectedRepo = integrationScope(7);
    render(
      <MemoryRouter initialEntries={['/integrations/7']}>
        <RepoPicker />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: 'Telegram Adrien' });
    expect(trigger.textContent).toContain('Telegram Adrien');
  });

  it('omits Integrations section when includeIntegrations is false', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <RepoPicker includeIntegrations={false} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'All sessions' }));
    expect(screen.queryByText('Integrations')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Telegram Adrien' })).toBeNull();
  });
});

describe('CardRepoBadge integration support', () => {
  it('renders integration name when integrationId is provided and falls back to Telegram', () => {
    const { rerender } = render(<CardRepoBadge show isGlobal integrationId={7} />);
    expect(screen.getByText('Telegram Adrien')).toBeTruthy();

    rerender(<CardRepoBadge show isGlobal integrationId={999} />);
    expect(screen.getByText('Telegram')).toBeTruthy();

    rerender(<CardRepoBadge show isGlobal integrationId={9} />);
    expect(screen.getByText('Slack')).toBeTruthy();
  });
});
