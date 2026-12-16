import { useState, useEffect, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, Link, Outlet, useLocation, useParams } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './queries/queryClientInstance.js';
import { AuthProvider, useAuth } from './hooks/useAuth.jsx';
import {
  Settings as SettingsIcon,
  Shield,
  LogOut,
  ChartNoAxesCombined,
  CircleDollarSign,
  Monitor,
} from 'lucide-react';
import NavbarTasksAndStats from './components/NavbarTasksAndStats.jsx';
import AnchoredMenu from './components/AnchoredMenu.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { isSessionWorkspacePathname } from '@baguette/shared/session-scope.js';
import { useMediaQuery } from './hooks/useMediaQuery.js';
import Login from './pages/Login.jsx';
import Invite from './pages/Invite.jsx';
import NotFound from './pages/NotFound.jsx';
const System = lazy(() => import('./pages/System.jsx'));
const Session = lazy(() => import('./pages/Session.jsx'));
const SessionDescription = lazy(() => import('./pages/SessionDescription.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
const Usage = lazy(() => import('./pages/Usage.jsx'));
const ModelPricing = lazy(() => import('./pages/ModelPricing.jsx'));
const Onboarding = lazy(() => import('./pages/Onboarding.jsx'));
import { SessionsProvider } from './context/SessionsContext.jsx';
import { RepoProvider } from './context/RepoContext.jsx';
import { IntegrationsProvider } from './context/IntegrationsContext.jsx';
import { useFilterRoutes } from './hooks/useFilterRoutes.js';
import RepoPicker from './components/RepoPicker.jsx';
import GitHubBadCredentialsListener from './components/GitHubBadCredentialsListener.jsx';
import BaguetteIcon from './components/svg/BaguetteIcon.jsx';
import ColorSchemeToggle from './components/ColorSchemeToggle.jsx';
import UserAvatar from './components/UserAvatar.jsx';
import { ColorSchemeProvider } from './hooks/useColorScheme.jsx';
import { CurrentUserProvider } from './context/CurrentUserContext.jsx';
import { AgentConfigProvider } from './context/AgentConfigContext.jsx';
import { LoadingState } from './components/Spinner.jsx';
import {
  DROPDOWN_PANEL_CLASS,
  MENU_ITEM_ACCENT_CLASS,
  MENU_ITEM_CLASS,
  NAV_CLASS,
  PAGE_BG,
} from './utils/ui.js';
import { GHOST_BUTTON_CLASS } from './utils/buttonStyles.js';
import { USER_STATUS_REVOKED } from '@baguette/shared/user-status.js';

function LoadingScreen() {
  return (
    <div className={`min-h-screen ${PAGE_BG} flex items-center justify-center`}>
      <LoadingState className="py-0" />
    </div>
  );
}

function AccountPendingScreen({ user, logout }) {
  const revoked = user.status === USER_STATUS_REVOKED;
  return (
    <div
      className={`min-h-screen ${PAGE_BG} flex items-center justify-center relative overflow-hidden`}
    >
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="w-[500px] h-[500px] bg-brand/[0.06] rounded-full blur-3xl" />
      </div>
      <div className="bg-nav rounded-2xl p-10 text-center max-w-sm w-full shadow-2xl border border-line relative">
        <BaguetteIcon className="w-16 h-16 mx-auto mb-4" />
        <h1 className="text-3xl font-bold text-fg mb-2 font-display">
          {revoked ? 'Access revoked' : 'Account Pending'}
        </h1>
        <p className="text-fg-muted mb-8 text-sm">
          {revoked ? (
            'Your access to this Baguette instance has been revoked.'
          ) : (
            <>
              <span className="text-heading font-medium">{user?.username ?? 'Your account'}</span>{' '}
              is awaiting admin approval. Please check back later.
            </>
          )}
        </p>
        <button
          type="button"
          onClick={logout}
          className={`${GHOST_BUTTON_CLASS} w-full inline-flex items-center justify-center gap-2`}
        >
          <LogOut className="w-4 h-4" />
          Log out
        </button>
      </div>
    </div>
  );
}

function Nav() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const { homeUrl } = useFilterRoutes();
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  useEffect(() => {
    setUserMenuOpen(false);
  }, [location.pathname]);

  if (!user) return null;

  const onOnboarding = location.pathname === '/onboarding';

  return (
    <nav className={`${NAV_CLASS} relative z-40 shrink-0`}>
      <div className="px-4 flex xl:grid xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-3 h-14 min-w-0">
        <Link to={homeUrl} className="flex items-center gap-2 shrink-0 min-w-0">
          <BaguetteIcon className="w-6 h-6 shrink-0" />
          <span className="hidden sm:inline text-fg font-semibold text-sm font-display whitespace-nowrap">
            Baguette
          </span>
        </Link>
        <div className="flex flex-1 min-w-0 items-center justify-end gap-2 sm:gap-3 xl:contents">
          <div className="relative z-10 flex items-center min-w-0 max-w-full xl:justify-self-center xl:justify-center">
            <NavbarTasksAndStats />
          </div>
          <div className="relative z-0 flex min-w-0 items-center gap-2 sm:gap-3 shrink-0 xl:max-w-full xl:justify-self-end xl:justify-end">
            <div className="hidden sm:block shrink-0">
              <ColorSchemeToggle />
            </div>
            {onOnboarding ? null : <RepoPicker className="shrink" shrinkableTrigger />}
            {onOnboarding ? null : (
              <div className="relative flex items-center gap-2 sm:gap-3 shrink-0">
                <AnchoredMenu
                  open={userMenuOpen}
                  onOpenChange={setUserMenuOpen}
                  placement="bottom-end"
                  className={`w-52 ${DROPDOWN_PANEL_CLASS} py-1`}
                  reference={({ ref, referenceProps }) => (
                    <button
                      type="button"
                      ref={ref}
                      {...referenceProps}
                      aria-label="Account menu"
                      aria-expanded={userMenuOpen}
                      aria-haspopup="menu"
                      onClick={(event) => {
                        referenceProps.onClick?.(event);
                        setUserMenuOpen((open) => !open);
                      }}
                      className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-control/50 transition-colors"
                    >
                      <UserAvatar user={user} size="md" />
                      <span className="hidden sm:block text-secondary text-sm">
                        {user.username}
                      </span>
                    </button>
                  )}
                >
                  <div role="menu" aria-label="Account menu">
                    <div className="sm:hidden">
                      <ColorSchemeToggle menuItem />
                    </div>
                    <div className="border-t border-strong mt-1 pt-1 sm:border-t-0 sm:mt-0 sm:pt-0">
                      <Link
                        to="/usage"
                        role="menuitem"
                        className={MENU_ITEM_CLASS}
                        onClick={() => setUserMenuOpen(false)}
                      >
                        <ChartNoAxesCombined className="w-4 h-4 text-faint" />
                        Usage
                      </Link>
                      <Link
                        to="/model-pricing"
                        role="menuitem"
                        className={MENU_ITEM_CLASS}
                        onClick={() => setUserMenuOpen(false)}
                      >
                        <CircleDollarSign className="w-4 h-4 text-faint" />
                        Model pricing
                      </Link>
                      <Link
                        to="/system"
                        role="menuitem"
                        className={MENU_ITEM_CLASS}
                        onClick={() => setUserMenuOpen(false)}
                      >
                        <Monitor className="w-4 h-4 text-faint" />
                        System
                      </Link>
                      <Link
                        to="/settings"
                        role="menuitem"
                        className={MENU_ITEM_CLASS}
                        onClick={() => setUserMenuOpen(false)}
                      >
                        <SettingsIcon className="w-4 h-4 text-faint" />
                        Settings
                      </Link>
                    </div>
                    {user.admin ? (
                      <div className="border-t border-strong mt-1 pt-1">
                        <Link
                          to="/admin"
                          role="menuitem"
                          className={MENU_ITEM_ACCENT_CLASS}
                          onClick={() => setUserMenuOpen(false)}
                        >
                          <Shield className="w-4 h-4" />
                          Admin
                        </Link>
                      </div>
                    ) : null}
                    <div className="border-t border-strong mt-1 pt-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={logout}
                        className={MENU_ITEM_CLASS}
                      >
                        <LogOut className="w-4 h-4 text-faint" />
                        Sign out
                      </button>
                    </div>
                  </div>
                </AnchoredMenu>
              </div>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <LoadingScreen />;

  if (!user) return <Navigate to="/login" />;
  if (!user.onboarding_completed && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" />;
  }

  return children;
}

function ProtectedLayout() {
  return (
    <ProtectedRoute>
      <Outlet />
    </ProtectedRoute>
  );
}

function ScrollablePageLayout() {
  return (
    <div className="flex-1 min-h-0 overflow-auto">
      <Outlet />
    </div>
  );
}

const SESSION_ROUTE_PATHS = [
  '/',
  '/shared',
  '/shared/sessions/:id',
  '/shared/loops',
  '/shared/loops/:loopId',
  '/global',
  '/global/sessions/:id',
  '/loops',
  '/loops/:loopId',
  '/global/loops',
  '/global/loops/:loopId',
  '/sessions/:id',
  '/repos/:repoId',
  '/repos/:repoId/loops',
  '/repos/:repoId/loops/:loopId',
  '/repos/:repoId/sessions/:id',
  '/integrations/:integrationId',
  '/integrations/:integrationId/sessions/:id',
];

function LegacySessionDescriptionRedirect() {
  const { id } = useParams();
  return <Navigate to={`/sessions/${id}/description`} replace />;
}

function PublicPage({ children }) {
  return <div className="flex-1 min-h-0 overflow-auto">{children}</div>;
}

function GuestOnly({ children }) {
  const { user } = useAuth();
  if (user) return <Navigate to="/" />;
  return <PublicPage>{children}</PublicPage>;
}

function OnboardingRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" />;
  if (user.onboarding_completed) return <Navigate to="/" />;
  return (
    <PublicPage>
      <Onboarding />
    </PublicPage>
  );
}

export function AppRouteSwitch() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <GuestOnly>
            <Login />
          </GuestOnly>
        }
      />
      <Route
        path="/invite/:token"
        element={
          <GuestOnly>
            <Invite />
          </GuestOnly>
        }
      />
      <Route element={<ProtectedLayout />}>
        {SESSION_ROUTE_PATHS.map((path) => (
          <Route key={path} path={path} element={<Session />} />
        ))}
        <Route path="/sessions/:id/description" element={<SessionDescription />} />
        <Route path="/session/:id/description" element={<LegacySessionDescriptionRedirect />} />
        <Route element={<ScrollablePageLayout />}>
          <Route path="/settings" element={<Settings />} />
          <Route path="/usage" element={<Usage />} />
          <Route path="/model-pricing" element={<ModelPricing />} />
          <Route path="/system" element={<System />} />
          <Route path="/admin/*" element={<Admin />} />
        </Route>
      </Route>
      <Route path="/account" element={<Navigate to="/settings" replace />} />
      <Route path="/onboarding" element={<OnboardingRoute />} />
      <Route
        path="*"
        element={
          <PublicPage>
            <NotFound />
          </PublicPage>
        }
      />
    </Routes>
  );
}

function AppRoutes() {
  const { loading } = useAuth();
  const { pathname } = useLocation();
  const isMdUp = useMediaQuery('(min-width: 768px)');

  if (loading) return <LoadingScreen />;

  // On phones the session/loop workspace drops the global navbar so the chat
  // gets the full height — the workspace header's back link takes over. The
  // list home and every other page keep the navbar.
  const showNav = isMdUp || !isSessionWorkspacePathname(pathname);

  return (
    <div className={`h-screen min-h-screen ${PAGE_BG} flex flex-col`}>
      {showNav ? <Nav /> : null}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <ErrorBoundary resetKey={pathname} title="This page hit an unexpected error">
          <Suspense fallback={<LoadingScreen />}>
            <AppRouteSwitch />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}

function AppContent() {
  const { user, loading, logout } = useAuth();

  if (loading) return <LoadingScreen />;

  if (user && !user.approved) {
    return <AccountPendingScreen user={user} logout={logout} />;
  }

  const routes = <AppRoutes />;

  if (!user) {
    return routes;
  }

  return (
    <AgentConfigProvider>
      <RepoProvider>
        <IntegrationsProvider>
          <SessionsProvider>
            <GitHubBadCredentialsListener />
            {routes}
          </SessionsProvider>
        </IntegrationsProvider>
      </RepoProvider>
    </AgentConfigProvider>
  );
}

function ThemedToaster() {
  return (
    <Toaster
      position="bottom-left"
      containerStyle={{ bottom: '1.5rem', left: '1.5rem' }}
      toastOptions={{
        duration: 5000,
        style: {
          background: 'var(--palette-control)',
          color: 'var(--palette-fg)',
          border: '1px solid var(--palette-line-strong)',
        },
      }}
    />
  );
}

function QueryDevtools() {
  const [Devtools, setDevtools] = useState(null);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    import('@tanstack/react-query-devtools').then((mod) => {
      setDevtools(() => mod.ReactQueryDevtools);
    });
  }, []);
  if (!Devtools) return null;
  return <Devtools initialIsOpen={false} buttonPosition="bottom-right" />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <CurrentUserProvider>
          <ColorSchemeProvider>
            <ErrorBoundary title="Baguette hit an unexpected error">
              <AppContent />
            </ErrorBoundary>
            <ThemedToaster />
          </ColorSchemeProvider>
        </CurrentUserProvider>
      </AuthProvider>
      <QueryDevtools />
    </QueryClientProvider>
  );
}
