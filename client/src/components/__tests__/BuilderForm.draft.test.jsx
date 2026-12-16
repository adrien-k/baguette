// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useBuilderFormDraft } from '../builder-form/useBuilderFormDraft.js';

const feathersFindPage = vi.fn();

vi.mock('../../feathers.js', () => ({
  sessionsService: { find: vi.fn() },
}));

vi.mock('../../queries/feathersFinders.js', () => ({
  feathersFindPage: (...args) => feathersFindPage(...args),
}));

function Harness(props) {
  const draft = useBuilderFormDraft({
    repos: [],
    loadingRepos: false,
    userSettings: { id: 1 },
    ...props,
  });
  return (
    <div>
      <div data-testid="scope">{draft.targetScope}</div>
      <div data-testid="prompt">{draft.initialPrompt}</div>
      <div data-testid="branch">{draft.branch}</div>
      <div data-testid="global">{String(draft.isGlobal)}</div>
      <div data-testid="restored-prompt">{String(draft.hasPersistedPromptRef.current)}</div>
      <button type="button" onClick={() => draft.setInitialPrompt('hello agent')}>
        set prompt
      </button>
      <button type="button" onClick={() => draft.setBranch('dev')}>
        set branch
      </button>
      <button type="button" onClick={() => draft.setTargetScopeFromUser('acme/picked')}>
        pick repo
      </button>
    </div>
  );
}

describe('useBuilderFormDraft', () => {
  beforeEach(() => {
    localStorage.clear();
    feathersFindPage.mockReset();
    feathersFindPage.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it('persists branch settings only after the prompt has text', () => {
    render(<Harness repoFullNameProp="acme/widgets" />);

    fireEvent.click(screen.getByRole('button', { name: 'set branch' }));
    const key = 'builder-form-acme/widgets';
    expect(JSON.parse(localStorage.getItem(key)).branch).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'set prompt' }));
    const saved = JSON.parse(localStorage.getItem(key));
    expect(saved.prompt).toBe('hello agent');
    expect(saved.branch).toBe('dev');
  });

  it('uses a loop storage key and a global key for the matching form', () => {
    const { unmount } = render(<Harness modeProp="loop" allowRepoChoice />);
    fireEvent.click(screen.getByRole('button', { name: 'set prompt' }));
    expect(localStorage.getItem('builder-loop-form-all')).toContain('hello agent');
    unmount();
    cleanup();
    localStorage.clear();

    render(<Harness isGlobalProp />);
    fireEvent.click(screen.getByRole('button', { name: 'set prompt' }));
    expect(localStorage.getItem('builder-form-global')).toContain('hello agent');
  });

  it('restores a saved prompt and does not treat an empty snapshot as an intentional draft', () => {
    localStorage.setItem(
      'builder-form-acme/widgets',
      JSON.stringify({ prompt: 'keep me', model: 'claude-x' })
    );
    render(<Harness repoFullNameProp="acme/widgets" />);
    expect(screen.getByTestId('prompt').textContent).toBe('keep me');
    expect(screen.getByTestId('restored-prompt').textContent).toBe('true');
  });

  it('hydrates the All-sessions repo from the account default without persisting that pick', async () => {
    const repos = [{ id: 5, full_name: 'acme/widgets' }];
    render(
      <Harness
        allowRepoChoice
        loadingRepos={false}
        repos={repos}
        userSettings={{ id: 1, default_repo_id: 5 }}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('scope').textContent).toBe('acme/widgets');
    });
    expect(feathersFindPage).not.toHaveBeenCalled();
    const saved = localStorage.getItem('builder-form-all');
    const parsed = saved ? JSON.parse(saved) : {};
    expect(parsed.targetScope).toBeUndefined();
  });

  it('keeps a saved repo pick ahead of the account default', async () => {
    localStorage.setItem('builder-form-all', JSON.stringify({ targetScope: 'saved/repo' }));
    render(
      <Harness
        allowRepoChoice
        repos={[{ id: 5, full_name: 'acme/widgets' }]}
        userSettings={{ id: 1, default_repo_id: 5 }}
      />
    );
    expect(screen.getByTestId('scope').textContent).toBe('saved/repo');
    fireEvent.click(screen.getByRole('button', { name: 'pick repo' }));
    expect(JSON.parse(localStorage.getItem('builder-form-all')).targetScope).toBe('acme/picked');
  });

  it('does not write localStorage while editing a loop', () => {
    render(
      <Harness
        editingLoop={{
          id: 9,
          is_global: false,
          repo_full_name: 'acme/widgets',
          prompt: 'existing',
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'set prompt' }));
    expect(localStorage.length).toBe(0);
    expect(screen.getByTestId('scope').textContent).toBe('acme/widgets');
  });
});
