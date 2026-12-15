// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  getUserSettings: vi.fn(),
  patchUserSettings: vi.fn(),
  findIntegrationSettings: vi.fn(),
  patchIntegrationSettings: vi.fn(),
  toastError: vi.fn(),
  user: { id: 1, username: 'adrien', approved: true, admin: true },
  integrations: [],
  repos: [],
}));

vi.mock('../../feathers.js', () => ({
  userTelegramSettingsService: {
    get: mocks.getUserSettings,
    patch: mocks.patchUserSettings,
  },
  userIntegrationSettingsService: {
    find: mocks.findIntegrationSettings,
    patch: mocks.patchIntegrationSettings,
  },
}));

vi.mock('../../hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock('../../context/IntegrationsContext.jsx', () => ({
  useIntegrationsContext: () => ({
    integrations: mocks.integrations,
    loading: false,
    refetch: vi.fn(),
    getIntegrationById: (id) => mocks.integrations.find((i) => String(i.id) === String(id)) ?? null,
  }),
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  useRepoContext: () => ({
    repos: mocks.repos,
  }),
}));

vi.mock('../settings/DefaultAgentPicker.jsx', () => ({
  default: ({ title, configId, onConfigIdChange, onModelChange, onModelParamsJsonChange }) => (
    <div data-testid="mock-default-agent-picker">
      <span>{title}</span>
      <span data-testid="picker-config-id">{configId ?? 'inherit'}</span>
      <button
        type="button"
        onClick={() => {
          onConfigIdChange(42);
          onModelChange('claude-haiku');
          onModelParamsJsonChange('[{"id":"effort","value":"low"}]');
        }}
      >
        Pick explicit model
      </button>
      <button
        type="button"
        onClick={() => {
          onConfigIdChange(null);
          onModelChange(null);
          onModelParamsJsonChange(null);
        }}
      >
        Use default builder
      </button>
    </div>
  ),
}));

vi.mock('../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import TelegramIntegrationsSection from '../TelegramIntegrationsSection.jsx';

function renderSection() {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  const Wrapper = ({ children }) => (
    <MemoryRouter>
      <QueryWrapper>{children}</QueryWrapper>
    </MemoryRouter>
  );
  return render(<TelegramIntegrationsSection />, { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: 1, username: 'adrien', approved: true, admin: true };
  mocks.integrations = [
    {
      id: 7,
      type: 'telegram',
      name: 'Baguette Bot',
      enabled: true,
      config: { bot_username: 'baguette_bot' },
    },
  ];
  mocks.repos = [
    { id: 10, full_name: 'acme/web' },
    { id: 20, full_name: 'acme/api' },
  ];
  mocks.getUserSettings.mockResolvedValue({
    id: 1,
    user_id: 1,
    telegram_username: 'adrien',
  });
  mocks.patchUserSettings.mockImplementation(async (_id, data) => ({
    id: 1,
    user_id: 1,
    telegram_username: data.telegram_username?.replace(/^@+/, '') ?? null,
  }));
  mocks.findIntegrationSettings.mockResolvedValue({
    data: [
      {
        id: 1,
        user_id: 1,
        integration_id: 7,
        default_chat_id: '987654321',
        allowed_repo_ids: [10],
        updated_at: '2026-12-14T00:00:00Z',
      },
    ],
  });
  mocks.patchIntegrationSettings.mockImplementation(async (id, data) => ({
    id: 1,
    user_id: 1,
    integration_id: Number(id),
    default_chat_id: data.default_chat_id ?? null,
    allowed_repo_ids: data.allowed_repo_ids ?? null,
    updated_at: '2026-12-14T00:01:00Z',
  }));
});

describe('TelegramIntegrationsSection (User Settings)', () => {
  it('shows Telegram username card and per-bot card with hydrated preferences', async () => {
    renderSection();

    expect(screen.getByText('Telegram username')).toBeTruthy();
    expect(screen.getByText('Baguette Bot')).toBeTruthy();
    const botLink = screen.getByRole('link', { name: /@baguette_bot/i });
    expect(botLink.getAttribute('href')).toBe('https://t.me/baguette_bot');
    expect(screen.getByText(/Manage bots in Admin/i)).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByLabelText(/Your Telegram handle/i).value).toBe('@adrien');
      expect(screen.getByLabelText(/Chat ID/i).value).toBe('987654321');
    });
  });

  it('saves Telegram username in its own card and chat ID/repos per bot', async () => {
    renderSection();
    await waitFor(() => {
      expect(screen.getByLabelText(/Your Telegram handle/i).value).toBe('@adrien');
      expect(screen.getByLabelText(/Chat ID/i).value).toBe('987654321');
    });

    fireEvent.change(screen.getByLabelText(/Your Telegram handle/i), {
      target: { value: '@adrien_dev' },
    });

    const saveButtons = screen.getAllByRole('button', { name: 'Save' });
    fireEvent.click(saveButtons[0]);

    await waitFor(() => {
      expect(mocks.patchUserSettings).toHaveBeenCalledWith('me', {
        telegram_username: '@adrien_dev',
      });
    });

    fireEvent.change(screen.getByLabelText(/Chat ID/i), {
      target: { value: '111222333' },
    });
    fireEvent.click(screen.getByLabelText('acme/api'));
    fireEvent.click(saveButtons[1]);

    await waitFor(() => {
      expect(mocks.patchIntegrationSettings).toHaveBeenCalledWith(7, {
        default_chat_id: '111222333',
        allowed_repo_ids: [10, 20],
      });
    });
  });

  it('prompts non-admin users to ask an admin when no bot is configured', async () => {
    mocks.user = { id: 2, username: 'bob', approved: true, admin: false };
    mocks.integrations = [];
    renderSection();

    expect(
      screen.getByText(/Ask an administrator to configure a Telegram bot in Admin → Telegram/i)
    ).toBeTruthy();
  });
});
