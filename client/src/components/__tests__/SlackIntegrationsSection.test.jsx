// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  findIntegrationSettings: vi.fn(),
  patchIntegrationSettings: vi.fn(),
  slackLinks: vi.fn(),
  toastError: vi.fn(),
  user: { id: 1, username: 'adrien', approved: true, admin: true },
  integrations: [],
  repos: [],
}));

vi.mock('../../feathers.js', () => ({
  userIntegrationSettingsService: {
    find: mocks.findIntegrationSettings,
    patch: mocks.patchIntegrationSettings,
    slackLinks: mocks.slackLinks,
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

vi.mock('../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import SlackIntegrationsSection from '../SlackIntegrationsSection.jsx';

function renderSection() {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  const Wrapper = ({ children }) => (
    <MemoryRouter>
      <QueryWrapper>{children}</QueryWrapper>
    </MemoryRouter>
  );
  return render(<SlackIntegrationsSection />, { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: 1, username: 'adrien', approved: true, admin: true };
  mocks.integrations = [
    {
      id: 3,
      type: 'slack',
      name: 'Baguette Slack',
      enabled: true,
      config: { team_name: 'Acme', allowed_repo_ids: null },
    },
    {
      id: 4,
      type: 'slack',
      name: 'Ops Slack',
      enabled: true,
      config: { team_name: 'Acme Ops', allowed_repo_ids: null },
    },
  ];
  mocks.repos = [
    { id: 10, full_name: 'acme/web' },
    { id: 20, full_name: 'acme/api' },
  ];
  mocks.findIntegrationSettings.mockResolvedValue({ data: [] });
  mocks.slackLinks.mockResolvedValue({
    data: [{ id: 1, integration_id: 3, slack_user_id: 'U12345', user_id: 1 }],
  });
  mocks.patchIntegrationSettings.mockImplementation(async (id, data) => ({
    id: 1,
    user_id: 1,
    integration_id: Number(id),
    default_chat_id: null,
    allowed_repo_ids: data.allowed_repo_ids ?? null,
    updated_at: '2026-12-14T00:01:00Z',
  }));
});

describe('SlackIntegrationsSection (User Settings)', () => {
  it('renders one entry per admin-configured Slack app with link status and auth hint', async () => {
    renderSection();

    expect(screen.getByText('Baguette Slack')).toBeTruthy();
    expect(screen.getByText('Ops Slack')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText(/U12345/)).toBeTruthy();
    });
    expect(screen.getByTestId('slack-auth-hint-4').textContent).toContain(
      'Chat with the agent in Slack'
    );
  });

  it('saves connected repositories per Slack app', async () => {
    renderSection();

    await waitFor(() => {
      expect(screen.getByText(/U12345/)).toBeTruthy();
    });

    const selectedRadios = screen.getAllByLabelText('Selected repositories');
    fireEvent.click(selectedRadios[0]);
    fireEvent.click(screen.getByLabelText('acme/web'));

    const saveButtons = screen.getAllByRole('button', { name: 'Save' });
    fireEvent.click(saveButtons[0]);

    await waitFor(() => {
      expect(mocks.patchIntegrationSettings).toHaveBeenCalledWith(3, {
        allowed_repo_ids: [10],
      });
    });
  });
});
