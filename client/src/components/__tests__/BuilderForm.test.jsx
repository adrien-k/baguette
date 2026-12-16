// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import BuilderForm from '../BuilderForm.jsx';

vi.mock('../../feathers.js', () => ({
  agentConfigsService: {
    lastUsed: vi.fn().mockResolvedValue({ agent_config_id: 1, model: 'm1', model_params: [] }),
  },
  mcpServersService: { find: vi.fn().mockResolvedValue({ data: [] }) },
  pluginsService: { find: vi.fn().mockResolvedValue([]) },
  sessionsService: {},
  skillsService: { listCatalog: vi.fn().mockResolvedValue({ skills: [] }) },
  usageModelPricingService: { find: vi.fn().mockResolvedValue({ data: [] }) },
}));

vi.mock('../../queries/feathersFinders.js', () => ({
  feathersFindPage: vi.fn().mockResolvedValue({ rows: [] }),
  feathersFind: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../context/CurrentUserContext.jsx', () => ({
  useCurrentUser: () => ({
    currentUser: {
      id: 1,
      default_usage_limit_action: 'stop',
      default_usage_limit: null,
      default_auto_load_skills: [],
    },
  }),
}));

vi.mock('../../context/IntegrationsContext.jsx', () => ({
  useIntegrationsContext: () => ({
    integrations: [],
    loading: false,
    getIntegrationById: () => null,
  }),
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  useRepoContext: () => ({ repos: [], loading: false }),
  GLOBAL_SCOPE: '__global__',
}));

vi.mock('../../hooks/useAgentConfigs.js', () => ({
  useAgentConfigs: () => ({
    configOptions: [{ key: '1', label: 'Claude', sdk: 'claude', default_model: null }],
    loading: false,
  }),
}));

vi.mock('../../hooks/useSdkMetas.js', () => ({
  useSdkMetas: () => ({
    getMeta: () => ({ supportsModelParams: false, appliesUserModelPrefs: false }),
  }),
}));

vi.mock('../../hooks/useAgentConfigModels.js', () => ({
  useAgentConfigModels: () => ({ models: [{ id: 'm1' }], stale: false }),
}));

vi.mock('../../hooks/useAgentPreferences.js', () => ({
  useCursorModelPrefs: () => ({ cursorModelPrefs: {}, setCursorModelPref: () => {} }),
}));

vi.mock('../../hooks/useGetBranches.js', () => ({
  useGetBranches: () => ({
    branches: [],
    loading: false,
    clearCacheAndReload: () => {},
    clearingCache: false,
  }),
}));

function renderForm(props) {
  const client = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(client);
  return render(
    <QueryWrapper>
      <MemoryRouter>
        <BuilderForm {...props} />
      </MemoryRouter>
    </QueryWrapper>
  );
}

describe('BuilderForm', () => {
  beforeEach(() => {
    localStorage.clear();
    if (!window.matchMedia) {
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      });
    }
    if (!window.ResizeObserver) {
      window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    cleanup();
  });

  it('starts a global session and clears the prompt after a successful submit', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderForm({ isGlobal: true, onSubmit });

    expect(screen.getByRole('link', { name: 'Configure the system prompt' })).toBeTruthy();
    const prompt = screen.getByPlaceholderText(/Leave empty to just open a session\./);
    fireEvent.change(prompt, { target: { value: 'ship the refactor' } });
    const start = screen
      .getAllByRole('button', { name: /Start/ })
      .find((button) => button.getAttribute('type') === 'submit');
    fireEvent.click(start);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.isGlobal).toBe(true);
    expect(payload.initialPrompt).toBe('ship the refactor');
    expect(payload.createNewBranch).toBe(true);
    await waitFor(() => {
      expect(prompt.value).toBe('');
    });
  });

  it('switches to loop controls when creating a loop', () => {
    renderForm({ isGlobal: true, onSubmit: vi.fn(), onCreateLoop: vi.fn() });
    fireEvent.click(screen.getByRole('tab', { name: 'Loop' }));
    expect(screen.getByPlaceholderText('Nightly dependency check')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Enabled' })).toBeTruthy();
  });
});
