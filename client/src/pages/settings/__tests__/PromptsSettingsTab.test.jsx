// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  promptTemplates: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../../feathers.js', () => ({
  systemService: {
    promptTemplates: (...args) => mocks.promptTemplates(...args),
  },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import PromptsSettingsTab from '../PromptsSettingsTab.jsx';

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PromptsSettingsTab', () => {
  it('exits Loading… after a fetch failure and retries', async () => {
    mocks.promptTemplates.mockRejectedValueOnce(new Error('templates down'));
    mocks.promptTemplates.mockResolvedValueOnce({
      session: 'BUILDER_PROMPT_READY',
      subagent: 'SUBAGENT_PROMPT_READY',
      review: 'REVIEW_PROMPT_READY',
    });

    render(
      <MemoryRouter>
        <PromptsSettingsTab />
      </MemoryRouter>
    );

    const retryButtons = await screen.findAllByRole('button', { name: 'Retry' });
    expect(retryButtons.length).toBe(3);
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Failed to load prompt templates',
      expect.any(Error)
    );

    fireEvent.click(retryButtons[0]);

    expect(await screen.findByText('BUILDER_PROMPT_READY')).toBeTruthy();
    expect(screen.getByText('SUBAGENT_PROMPT_READY')).toBeTruthy();
    expect(screen.getByText('REVIEW_PROMPT_READY')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mocks.promptTemplates).toHaveBeenCalledTimes(2);
  });
});
