// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { scheduleFromLoop } from '../../utils/loopSchedule.js';
import BuilderAdvancedOptions from '../builder-form/BuilderAdvancedOptions.jsx';
import LoopFormControls from '../builder-form/LoopFormControls.jsx';

afterEach(cleanup);

describe('LoopFormControls', () => {
  it('edits the loop label', () => {
    const setLoopName = vi.fn();
    render(<LoopFormControls part="label" loopName="" setLoopName={setLoopName} />);
    fireEvent.change(screen.getByPlaceholderText('Nightly dependency check'), {
      target: { value: 'Nightly' },
    });
    expect(setLoopName).toHaveBeenCalledWith('Nightly');
  });

  it('renders the schedule picker and toggles loop settings', () => {
    const setLoopEnabled = vi.fn();
    const { rerender } = render(
      <LoopFormControls
        part="schedule"
        schedule={scheduleFromLoop(null)}
        onChange={() => {}}
        disabled={false}
      />
    );
    expect(screen.getByRole('button', { name: 'Interval' })).toBeTruthy();

    rerender(
      <LoopFormControls
        part="toggles"
        loopEnabled={false}
        setLoopEnabled={setLoopEnabled}
        loopReadOnly={false}
        singleSession={false}
        setSingleSession={() => {}}
        isGlobal={false}
        newBranch
        setNewBranchFromUser={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Enabled' }));
    expect(setLoopEnabled).toHaveBeenCalledWith(true);
    expect(
      screen.getByRole('switch', { name: 'Create new branch' }).getAttribute('aria-checked')
    ).toBe('true');
  });

  it('shows single-session fields only when that mode is on, and labels the save button', () => {
    const { rerender } = render(
      <LoopFormControls part="singleSession" singleSession={false} initialMessage="" />
    );
    expect(screen.queryByText('Single session options')).toBeNull();

    rerender(
      <LoopFormControls
        part="singleSession"
        singleSession
        initialMessage=""
        setInitialMessage={() => {}}
        loopReadOnly={false}
        clearContext={false}
        setClearContext={() => {}}
        includeLastLoopMessage={false}
        setIncludeLastLoopMessage={() => {}}
      />
    );
    expect(screen.getByText('Single session options')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Include last loop message' }).disabled).toBe(true);

    rerender(
      <LoopFormControls part="save" canSubmit onSave={() => {}} loading={false} editing={false} />
    );
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
  });
});

function optionsProps(overrides = {}) {
  return {
    section: 'options',
    isShared: false,
    setIsShared: () => {},
    loopReadOnly: false,
    isLoop: false,
    loopToggles: null,
    singleSessionPanel: null,
    usageLimitAction: 'stop',
    setUsageLimitAction: () => {},
    usageLimitText: '',
    setUsageLimitText: () => {},
    skillCatalog: [],
    selectedAutoLoadSkills: [],
    setSelectedAutoLoadSkills: () => {},
    showBranchNameField: false,
    branchName: '',
    setBranchName: () => {},
    hasMcpOrPlugins: false,
    mcpCatalog: [],
    mcpEnabled: {},
    setMcpEnabled: () => {},
    availablePlugins: [],
    selectedPlugins: [],
    setSelectedPlugins: () => {},
    ...overrides,
  };
}

function advancedOptionsButton() {
  return screen.getByRole('button', { name: 'Advanced options' });
}

function visibleText(text) {
  const match = screen.getAllByText(text).find((el) => !el.closest('[hidden]'));
  if (!match) throw new Error(`No visible text: ${text}`);
  return match;
}

describe('BuilderAdvancedOptions', () => {
  it('renders a RefreshCw control and reloads branches', () => {
    const clearCacheAndReload = vi.fn();
    const { rerender } = render(
      <BuilderAdvancedOptions
        section="scope"
        allowRepoChoice={false}
        isGlobal={false}
        branch="main"
        setBranch={() => {}}
        branches={['main']}
        loadingBranches={false}
        repoFullName="acme/widgets"
        clearCacheAndReload={clearCacheAndReload}
        clearingCache={false}
      />
    );
    expect(screen.getByText('Branch')).toBeTruthy();
    expect(screen.getByText('widgets')).toBeTruthy();
    const refresh = screen.getByRole('button', { name: 'Clear cache and reload branches' });
    expect(refresh.getAttribute('title')).toBe('Clear cache and reload branches');
    expect(screen.queryByText('↺')).toBeNull();
    const icon = refresh.querySelector('svg');
    expect(icon).toBeTruthy();
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.getAttribute('class')).not.toContain('animate-spin');
    fireEvent.click(refresh);
    expect(clearCacheAndReload).toHaveBeenCalledTimes(1);

    rerender(
      <BuilderAdvancedOptions
        section="scope"
        allowRepoChoice={false}
        isGlobal={false}
        branch="main"
        setBranch={() => {}}
        branches={['main']}
        loadingBranches={false}
        repoFullName="acme/widgets"
        clearCacheAndReload={clearCacheAndReload}
        clearingCache
      />
    );
    expect(
      screen
        .getByRole('button', { name: 'Clear cache and reload branches' })
        .querySelector('svg')
        .getAttribute('class')
    ).toContain('animate-spin');
  });

  it('toggles sharing, shows the overage cap, and a new branch name field', () => {
    const setIsShared = vi.fn();
    render(
      <BuilderAdvancedOptions
        {...optionsProps({
          setIsShared,
          usageLimitAction: 'continue',
          showBranchNameField: true,
        })}
      />
    );
    const disclosure = advancedOptionsButton();
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(visibleText('Usage: continue')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Shared' })).toBeNull();
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('Usage: continue')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Shared' }));
    expect(setIsShared).toHaveBeenCalledWith(true);
    expect(screen.getByText(/Overage Usage limit/)).toBeTruthy();
    expect(screen.getByPlaceholderText('my-feature-branch')).toBeTruthy();
  });

  it('shows summary pills while collapsed and reveals controls when opened', () => {
    render(
      <BuilderAdvancedOptions
        {...optionsProps({
          isShared: true,
          usageLimitText: '4.5',
          usageLimitAction: 'continue',
          skillCatalog: [{ label: 'review', name: 'review' }],
          selectedAutoLoadSkills: ['review', 'plan'],
          showBranchNameField: true,
          branchName: ' feat/next ',
          hasMcpOrPlugins: true,
          mcpCatalog: [
            { id: 1, name: 'docs', url: 'https://example.test/mcp' },
            { id: 2, name: 'ci', url: 'https://example.test/ci' },
          ],
          mcpEnabled: { 1: true, 2: false },
          availablePlugins: [
            { id: 'p1', name: 'Lint', marketplace_repo: 'acme', plugin_path: '.' },
          ],
          selectedPlugins: ['p1'],
        })}
      />
    );
    const disclosure = advancedOptionsButton();
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.getAttribute('aria-controls')).toBeTruthy();
    expect(visibleText('Shared')).toBeTruthy();
    expect(visibleText('Overage: $4.5')).toBeTruthy();
    expect(visibleText('2 skills')).toBeTruthy();
    expect(visibleText('Branch: feat/next')).toBeTruthy();
    expect(visibleText('1 MCP server')).toBeTruthy();
    expect(visibleText('1 plugin')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /docs/ })).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('Branch: feat/next')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Shared' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.getByRole('checkbox', { name: /docs/ })).toBeTruthy();
    expect(screen.getByText('Plugins')).toBeTruthy();
    expect(screen.getByText('Preload skills')).toBeTruthy();
  });

  it('uses singular summary labels and keeps loop toggles outside the disclosure', () => {
    render(
      <BuilderAdvancedOptions
        {...optionsProps({
          isLoop: true,
          loopToggles: (
            <LoopFormControls
              part="toggles"
              loopEnabled
              setLoopEnabled={() => {}}
              loopReadOnly={false}
              singleSession={false}
              setSingleSession={() => {}}
              isGlobal={false}
              newBranch
              setNewBranchFromUser={() => {}}
            />
          ),
          singleSessionPanel: <div>Single session options</div>,
          selectedAutoLoadSkills: ['review'],
          hasMcpOrPlugins: true,
          mcpCatalog: [
            { id: 'a', name: 'docs', url: 'https://example.test/mcp' },
            { id: 'b', name: 'ci', url: 'https://example.test/ci' },
          ],
          mcpEnabled: { a: true, b: true },
          availablePlugins: [
            { id: 'p1', name: 'Lint', marketplace_repo: 'acme', plugin_path: '.' },
            { id: 'p2', name: 'Test', marketplace_repo: 'acme', plugin_path: '.' },
          ],
          selectedPlugins: ['p1', 'p2'],
        })}
      />
    );
    expect(screen.getByRole('switch', { name: 'Enabled' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Single session' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Create new branch' })).toBeTruthy();
    expect(screen.getByText('Single session options')).toBeTruthy();
    expect(visibleText('1 skill')).toBeTruthy();
    expect(visibleText('2 MCP servers')).toBeTruthy();
    expect(visibleText('2 plugins')).toBeTruthy();
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('auto-expands when editing a loop with overrides and re-evaluates on loop change', () => {
    const plain = {
      id: 1,
      is_shared: false,
      usage_limit_action: 'stop',
      usage_limit: null,
      auto_load_skills: [],
      plugins: [],
      mcp_servers: {},
    };
    const { rerender } = render(
      <BuilderAdvancedOptions {...optionsProps({ editingLoop: plain })} />
    );
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('false');

    rerender(
      <BuilderAdvancedOptions
        {...optionsProps({
          editingLoop: { id: 2, is_shared: true, plugins: ['p1'] },
          isShared: true,
          selectedPlugins: ['p1'],
        })}
      />
    );
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Shared' })).toBeTruthy();

    fireEvent.click(advancedOptionsButton());
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('false');
    rerender(
      <BuilderAdvancedOptions
        {...optionsProps({
          editingLoop: { id: 2, is_shared: true, plugins: ['p1'], updated_at: 'later' },
          isShared: true,
          selectedPlugins: ['p1'],
        })}
      />
    );
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('false');

    rerender(
      <BuilderAdvancedOptions
        {...optionsProps({ editingLoop: { ...plain, id: 3 }, defaultExpanded: true })}
      />
    );
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('true');

    rerender(
      <BuilderAdvancedOptions
        {...optionsProps({
          editingLoop: { id: 4, branch_name: 'feat/keep', usage_limit: 2 },
          defaultExpanded: false,
        })}
      />
    );
    expect(advancedOptionsButton().getAttribute('aria-expanded')).toBe('false');
  });
});
