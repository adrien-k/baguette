// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ALL_REPOS, GLOBAL_SCOPE, integrationScope } from '@baguette/shared/session-scope.js';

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

describe('RepoPicker Bots and Global scope', () => {
  it('omits integration filters, labels global scope "Bots and Global", and navigates to /global', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <RepoPicker />
        <LocationProbe />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: 'All sessions' });
    fireEvent.click(trigger);

    expect(screen.queryByText('Integrations')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Telegram Adrien' })).toBeNull();

    const globalOption = screen.getByRole('button', { name: 'Bots and Global' });
    fireEvent.click(globalOption);

    expect(mocks.setSelectedRepo).toHaveBeenCalledWith(GLOBAL_SCOPE);
    expect(screen.getByTestId('pathname').textContent).toBe('/global');
  });

  it('supports custom globalLabel (e.g. Global in new session form)', () => {
    mocks.selectedRepo = GLOBAL_SCOPE;
    render(
      <MemoryRouter initialEntries={['/global']}>
        <RepoPicker includeAllSessions={false} globalLabel="Global" />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: 'Global' });
    expect(trigger.textContent).toContain('Global');
  });

  it('still shows integration name on trigger button for direct /integrations/:id deep links', () => {
    mocks.selectedRepo = integrationScope(7);
    render(
      <MemoryRouter initialEntries={['/integrations/7']}>
        <RepoPicker />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: 'Telegram Adrien' });
    expect(trigger.textContent).toContain('Telegram Adrien');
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
