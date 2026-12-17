// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MergeConfirmModal from '../MergeConfirmModal.jsx';

afterEach(() => {
  cleanup();
});

describe('MergeConfirmModal', () => {
  it('asks the agent to fix using the merge error, not git-sync copy', () => {
    const onAskAgentToFix = vi.fn();
    render(
      <MergeConfirmModal
        prNumber={12}
        baseBranch="main"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        error="Required status check ci is failing."
        onAskAgentToFix={onAskAgentToFix}
      />
    );

    expect(screen.getByText('Required status check ci is failing.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask the agent to fix' }));
    expect(onAskAgentToFix).toHaveBeenCalledTimes(1);
  });

  it('hides the ask-to-fix action when no handler is provided', () => {
    render(
      <MergeConfirmModal
        prNumber={12}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        error="Pull Request is not mergeable"
      />
    );

    expect(screen.queryByRole('button', { name: 'Ask the agent to fix' })).toBeNull();
  });
});
