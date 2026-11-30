// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  getUserSettings: vi.fn(),
  patchUserSettings: vi.fn(),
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
    default_chat_id: '987654321',
    allowed_repo_ids: [10],
    inbound_agent_config_id: null,
    inbound_model: null,
  });
  mocks.patchUserSettings.mockImplementation(async (_id, data) => ({
    id: 1,
    user_id: 1,
    telegram_username: data.telegram_username?.replace(/^@+/, '') ?? null,
    default_chat_id: data.default_chat_id ?? null,
    allowed_repo_ids: data.allowed_repo_ids ?? null,
    inbound_agent_config_id: data.inbound_agent_config_id ?? null,
    inbound_model: data.inbound_model ?? null,
  }));
});

describe('TelegramIntegrationsSection (User Settings)', () => {
  it('shows configured global bots, usage instructions, and hydrated user preferences', async () => {
    renderSection();

    expect(screen.getByText('Baguette Bot')).toBeTruthy();
    const botLink = screen.getByRole('link', { name: /@baguette_bot/i });
    expect(botLink.getAttribute('href')).toBe('https://t.me/baguette_bot');
    expect(screen.getByText(/How to use/i)).toBeTruthy();
    expect(screen.getByText(/Manage bots in Admin/i)).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByLabelText(/Your Telegram handle/i).value).toBe('@adrien');
    });
    expect(screen.getByLabelText(/Default chat ID/i).value).toBe('987654321');
    expect(screen.getByTestId('picker-config-id').textContent).toBe('inherit');
  });

  it('saves updated Telegram handle, explicit inbound model, and selected repositories', async () => {
    renderSection();
    await waitFor(() => {
      expect(screen.getByLabelText(/Your Telegram handle/i).value).toBe('@adrien');
    });

    fireEvent.change(screen.getByLabelText(/Your Telegram handle/i), {
      target: { value: '@adrien_dev' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pick explicit model' }));
    fireEvent.click(screen.getByLabelText('acme/api'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mocks.patchUserSettings).toHaveBeenCalledWith('me', {
        telegram_username: '@adrien_dev',
        default_chat_id: '987654321',
        allowed_repo_ids: [10, 20],
        inbound_agent_config_id: 42,
        inbound_model: { model: 'claude-haiku', model_params: [{ id: 'effort', value: 'low' }] },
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
    expect(screen.queryByText(/Manage bots in Admin/i)).toBeNull();
  });
});
