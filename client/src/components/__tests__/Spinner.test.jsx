// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LoadingState, Spinner } from '../Spinner.jsx';

afterEach(cleanup);

describe('Spinner', () => {
  it('is decorative when no label is passed', () => {
    const { container } = render(<Spinner />);
    const icon = container.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.classList.contains('animate-spin')).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('exposes a status label when label is passed', () => {
    render(<Spinner label="Loading conversation" />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Loading conversation');
    expect(status.querySelector('.sr-only')).not.toBeNull();
    expect(status.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
  });
});

describe('LoadingState', () => {
  it('renders a status placeholder with the default label', () => {
    render(<LoadingState />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toContain('Loading…');
    expect(status.querySelector('svg')).not.toBeNull();
  });
});
