// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SessionIdLabel from '../SessionIdLabel.jsx';

afterEach(() => {
  cleanup();
});

describe('SessionIdLabel', () => {
  it('renders the session id as #<id>', () => {
    render(<SessionIdLabel sessionId={1304} />);
    const label = screen.getByTestId('session-id-label');
    expect(label.textContent).toBe('#1304');
    expect(label.getAttribute('title')).toBe('Session ID');
  });

  it('renders nothing without a session id', () => {
    const { container } = render(<SessionIdLabel sessionId={null} />);
    expect(container.textContent).toBe('');
    expect(screen.queryByTestId('session-id-label')).toBeNull();
  });
});
