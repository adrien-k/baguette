// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('../hooks/useAuth.jsx', () => ({
  useAuth: () => ({
    user: {
      id: 1,
      username: 'ada',
      approved: true,
      onboarding_completed: true,
      admin: true,
    },
    loading: false,
    logout: vi.fn(),
  }),
  AuthProvider: ({ children }) => children,
}));

vi.mock('../pages/Admin.jsx', () => ({
  default: () => <h1>Admin</h1>,
}));
vi.mock('../pages/Session.jsx', () => ({
  default: () => <h1>Session</h1>,
}));
vi.mock('../pages/SessionDescription.jsx', () => ({
  default: () => <h1>Session description</h1>,
}));
vi.mock('../pages/Settings.jsx', () => ({
  default: () => <h1>Settings</h1>,
}));
vi.mock('../pages/Usage.jsx', () => ({
  default: () => null,
}));
vi.mock('../pages/ModelPricing.jsx', () => ({
  default: () => null,
}));
vi.mock('../pages/System.jsx', () => ({
  default: () => null,
}));
vi.mock('../pages/Onboarding.jsx', () => ({
  default: () => null,
}));

import { AppRouteSwitch } from '../App.jsx';

afterEach(cleanup);

function Pathname() {
  const { pathname } = useLocation();
  return <div data-testid="pathname">{pathname}</div>;
}

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Pathname />
      <Suspense fallback={<div>loading route</div>}>
        <AppRouteSwitch />
      </Suspense>
    </MemoryRouter>
  );
}

describe('App routes', () => {
  it('renders NotFound for an unknown path', () => {
    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(screen.getByTestId('pathname').textContent).toBe('/does-not-exist');
  });

  it('redirects /session/:id/description to /sessions/:id/description', async () => {
    renderAt('/session/42/description');
    await waitFor(() => {
      expect(screen.getByTestId('pathname').textContent).toBe('/sessions/42/description');
    });
    expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull();
  });

  it('renders Admin for /admin and /admin/* from the single splat route', async () => {
    const { unmount } = renderAt('/admin');
    expect(await screen.findByRole('heading', { name: 'Admin' })).toBeTruthy();
    unmount();

    renderAt('/admin/extra');
    expect(await screen.findByRole('heading', { name: 'Admin' })).toBeTruthy();
  });
});
