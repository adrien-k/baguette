// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  budgetStatus: vi.fn(),
  patch: vi.fn(),
}));

vi.mock('../../../feathers.js', () => ({
  usageService: { budgetStatus: mocks.budgetStatus },
  sessionsService: { patch: mocks.patch },
}));

vi.mock('../../../context/CurrentUserContext.jsx', () => ({
  useCurrentUser: () => ({ currentUser: { id: 7 } }),
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

import SessionStatusBanners from '../SessionStatusBanners.jsx';
import { toastError } from '../../../utils/toastError.jsx';

const session = { id: 4, user_id: 7, max_budget_usd: 10, archived_at: null };

function renderBanners() {
  const client = createTestQueryClient();
  return render(
    <SessionStatusBanners session={session} isArchiving={false} isReadonly={false} error={null} />,
    { wrapper: makeQueryClientWrapper(client) }
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SessionStatusBanners budget', () => {
  it('shows a warning and lets the owner raise the session cap', async () => {
    mocks.budgetStatus.mockResolvedValue({
      exceeded: false,
      exceeded_scopes: [],
      warnings: [{ scope: 'session', spent_usd: 8.5, limit_usd: 10, pct: 85 }],
      session_spent_usd: 8.5,
      session_limit_usd: 10,
      budget_alert_pct: 80,
    });
    mocks.patch.mockResolvedValue({ id: 4, max_budget_usd: 20 });

    renderBanners();

    expect(await screen.findByText(/Budget warning/)).toBeTruthy();
    expect(screen.getByText(/Session budget: \$8\.50 of \$10\.00/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Session budget cap'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(4, { max_budget_usd: 20 });
    });
  });

  it('shows a hard stop when spend is at the cap and toasts patch failures', async () => {
    mocks.budgetStatus.mockResolvedValue({
      exceeded: true,
      exceeded_scopes: [{ scope: 'session', spent_usd: 12, limit_usd: 10, pct: 120 }],
      warnings: [],
      session_spent_usd: 12,
      session_limit_usd: 10,
      budget_alert_pct: 80,
    });
    mocks.patch.mockRejectedValue(new Error('nope'));

    renderBanners();

    expect(await screen.findByText(/Budget exceeded/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Double cap' }));
    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(4, { max_budget_usd: 20 });
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Failed to update session budget', expect.any(Error));
    });
  });
});
