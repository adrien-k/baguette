// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CopyButton from '../CopyButton.tsx';
import { toastError } from '../../../utils/toastError.jsx';

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CopyButton', () => {
  it('has an accessible name and reports clipboard failures', async () => {
    const err = new Error('denied');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(err) },
    });

    render(<CopyButton text="hello" />);

    const button = screen.getByRole('button', { name: 'Copy' });
    expect(button.getAttribute('type')).toBe('button');
    fireEvent.click(button);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Failed to copy', err);
    });
  });
});
