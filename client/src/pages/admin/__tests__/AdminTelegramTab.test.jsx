// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  toastError: vi.fn(),
  integrations: [],
}));

vi.mock('../../../feathers.js', () => ({
  integrationsService: {
    create: mocks.create,
    patch: mocks.patch,
    remove: mocks.remove,
    test: mocks.test,
  },
}));

vi.mock('../../../context/IntegrationsContext.jsx', () => ({
  useIntegrationsContext: () => ({
    integrations: mocks.integrations,
    loading: false,
    refetch: vi.fn(),
    getIntegrationById: (id) => mocks.integrations.find((i) => String(i.id) === String(id)) ?? null,
  }),
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import AdminTelegramTab from '../AdminTelegramTab.jsx';

function renderTab() {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  const Wrapper = ({ children }) => (
    <MemoryRouter>
      <QueryWrapper>{children}</QueryWrapper>
    </MemoryRouter>
  );
  return render(<AdminTelegramTab />, { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.integrations = [
    {
      id: 1,
      type: 'telegram',
      name: 'Baguette Bot',
      enabled: true,
      token_masked: '****1234',
      config: { bot_username: 'baguette_bot' },
    },
  ];
  mocks.create.mockResolvedValue({ id: 2, type: 'telegram', name: 'Ops Bot', enabled: true });
  mocks.test.mockResolvedValue({ ok: true, username: 'baguette_bot' });
});

describe('AdminTelegramTab', () => {
  it('displays BotFather Threaded Mode and /session setup instructions and lists configured bots', () => {
    renderTab();

    expect(screen.getByText(/How to create & configure the bot/i)).toBeTruthy();
    expect(screen.getAllByText(/Threaded Mode/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Sidebar mode/i)).toBeTruthy();
    expect(screen.getByText(/Disallow users to create new threads/i)).toBeTruthy();
    expect(screen.getByText(/\/setcommands/i)).toBeTruthy();
    const commandsBlock = screen.getByTestId('botfather-commands-block');
    expect(commandsBlock.textContent).toContain('archive - Archive session and close topic thread');
    expect(commandsBlock.textContent).toContain('status - Check status of current session');
    expect(commandsBlock.textContent).toContain('stop - Stop active builder turn');
    expect(commandsBlock.textContent).toContain('id - Show session and topic IDs');
    expect(commandsBlock.textContent).not.toContain('new - ');
    expect(commandsBlock.textContent).not.toContain('start - ');
    expect(screen.getByText('Baguette Bot')).toBeTruthy();
    expect(screen.getByText('@baguette_bot')).toBeTruthy();
    expect(screen.getByText('****1234')).toBeTruthy();
  });

  it('copies BotFather commands to clipboard when clicking Copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Copy BotFather commands' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        [
          'archive - Archive session and close topic thread',
          'status - Check status of current session',
          'stop - Stop active builder turn',
          'id - Show session and topic IDs',
        ].join('\n')
      );
      expect(screen.getByText('Copied')).toBeTruthy();
    });
  });

  it('creates a new global Telegram bot and tests an existing bot', async () => {
    renderTab();

    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => {
      expect(mocks.test).toHaveBeenCalledWith({ id: 1 });
      expect(screen.getByText('Connected as @baguette_bot')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Add Telegram bot/i }));
    fireEvent.change(screen.getByLabelText(/Bot name/i), { target: { value: 'Ops Bot' } });
    fireEvent.change(screen.getByLabelText(/Bot token/i), { target: { value: '999:SECRET_TOK' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bot' }));

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        type: 'telegram',
        name: 'Ops Bot',
        token: '999:SECRET_TOK',
        enabled: true,
      });
    });
  });
});
