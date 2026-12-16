// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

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

  const findSlack = vi.fn();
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
    'instanceSettingsService',
    'loopsService',
    'usersService',
    'usageModelPricingService',
    'usageService',
    'pluginsService',
    'skillsService',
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
  feathers.slackService = service({ find: findSlack });

  return { feathers, findSlack, toastError: vi.fn() };
});

vi.mock('../../../feathers.js', () => mocks.feathers);

vi.mock('../../../hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: { id: 1, admin: true, username: 'ada' } }),
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import { SlackTab } from '../GlobalSettingsSections.jsx';

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SlackTab', () => {
  it('exits Loading… after a fetch failure and retries', async () => {
    mocks.findSlack.mockRejectedValueOnce(new Error('slack down'));
    mocks.findSlack.mockResolvedValueOnce([]);

    render(<SlackTab />);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByText('Failed to load Slack apps.')).toBeTruthy();
    expect(mocks.toastError).toHaveBeenCalledWith('Failed to load Slack apps', expect.any(Error));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('No Slack apps configured.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mocks.findSlack).toHaveBeenCalledTimes(2);
  });
});
