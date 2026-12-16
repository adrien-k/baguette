// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => {
  function service(extra = {}) {
    return {
      find: vi.fn().mockResolvedValue({ data: [] }),
      get: vi.fn().mockResolvedValue({}),
      create: vi.fn(),
      patch: vi.fn(),
      remove: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      ...extra,
    };
  }

  const getInstanceSettings = vi.fn();
  const names = [
    'sessionsService',
    'messagesService',
    'agentsService',
    'agentObserversService',
    'tasksService',
    'reposService',
    'userReposService',
    'secretsService',
    'queuedMessagesService',
    'loopsService',
    'usersService',
    'usageModelPricingService',
    'usageService',
    'pluginsService',
    'skillsService',
    'slackService',
    'publicStorageService',
    'sessionIssuesService',
    'sessionTodosService',
    'sessionPlansService',
    'sessionImagesService',
    'sessionFilesService',
    'agentModelPresetsService',
    'agentConfigsService',
    'codexLoginService',
    'mcpServersService',
    'integrationsService',
    'userIntegrationSettingsService',
    'userTelegramSettingsService',
  ];
  const feathers = { clearSseConnectionOnLogout: vi.fn() };
  for (const name of names) feathers[name] = service();
  feathers.instanceSettingsService = service({ get: getInstanceSettings });

  return { feathers, getInstanceSettings, toastError: vi.fn() };
});

vi.mock('../../feathers.js', () => mocks.feathers);

vi.mock('../../hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: { id: 1, admin: true, username: 'ada' } }),
}));

vi.mock('../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import Admin from '../Admin.jsx';

const GITHUB_APP = {
  configured: true,
  slug: 'baguette',
  app_id: '42',
  client_id: 'Iv1.abc',
};

function renderGithubTab() {
  return render(
    <MemoryRouter initialEntries={['/admin?tab=github']}>
      <Admin />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Admin GithubAppTab', () => {
  it('exits Loading… after a fetch failure and retries', async () => {
    mocks.getInstanceSettings.mockRejectedValueOnce(new Error('network down'));
    mocks.getInstanceSettings.mockResolvedValueOnce(GITHUB_APP);

    renderGithubTab();

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByText('Failed to load GitHub App settings.')).toBeTruthy();
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Failed to load GitHub App settings',
      expect.any(Error)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('baguette')).toBeTruthy();
    expect(screen.getAllByText('Configured').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mocks.getInstanceSettings).toHaveBeenCalledTimes(2);
  });
});
