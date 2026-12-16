// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  breakdown: vi.fn(async () => []),
  usageUsers: vi.fn(async () => []),
  usageModels: vi.fn(async () => []),
  activeAgents: vi.fn(async () => []),
  topSessions: vi.fn(async () => [
    {
      session_id: 9,
      label: 'Expensive session',
      username: 'alice',
      cost_usd: 12.5,
      user_id: 1,
    },
  ]),
  byLoop: vi.fn(async () => [
    { loop_id: 3, name: 'Nightly', budget_period: 'monthly', cost_usd: 12.5 },
  ]),
  budgetStatus: vi.fn(async () => ({
    user_daily_spent_usd: 4,
    user_daily_limit_usd: 10,
    user_monthly_spent_usd: 12.5,
    user_monthly_limit_usd: 40,
    budget_alert_pct: 80,
  })),
}));

vi.mock('../../feathers.js', () => ({
  usageService: {
    breakdown: mocks.breakdown,
    usageUsers: mocks.usageUsers,
    usageModels: mocks.usageModels,
    activeAgents: mocks.activeAgents,
    topSessions: mocks.topSessions,
    byLoop: mocks.byLoop,
    budgetStatus: mocks.budgetStatus,
  },
  usersService: { get: vi.fn() },
  sessionsService: { on: vi.fn(), off: vi.fn() },
  agentsService: { on: vi.fn(), off: vi.fn() },
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  useRepoContext: () => ({ repos: [], selectedRepo: null }),
  GLOBAL_SCOPE: '__global__',
  ALL_REPOS: '__all__',
  SHARED_SCOPE: '__shared__',
}));

import Usage from '../Usage.jsx';

function renderUsage() {
  const client = createTestQueryClient();
  const Wrapper = makeQueryClientWrapper(client);
  return render(
    <Wrapper>
      <MemoryRouter initialEntries={['/usage?days=30']}>
        <Usage />
      </MemoryRouter>
    </Wrapper>
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Usage drilldowns', () => {
  it('renders user budget meters and session and loop cost tables', async () => {
    renderUsage();

    expect(await screen.findByText('Daily budget')).toBeTruthy();
    expect(screen.getByText('Monthly budget')).toBeTruthy();
    expect(screen.getByText('$4.00 / $10.00')).toBeTruthy();
    expect(screen.getByText('$12.50 / $40.00')).toBeTruthy();
    expect(await screen.findByText('Top sessions by cost')).toBeTruthy();
    expect(screen.getByText('Expensive session')).toBeTruthy();
    expect(screen.getByText('Spend by loop')).toBeTruthy();
    expect(screen.getByText('Nightly')).toBeTruthy();
    expect(screen.getByText('monthly')).toBeTruthy();

    await waitFor(() => {
      expect(mocks.topSessions).toHaveBeenCalled();
      expect(mocks.byLoop).toHaveBeenCalled();
      expect(mocks.budgetStatus).toHaveBeenCalled();
    });
  });
});
