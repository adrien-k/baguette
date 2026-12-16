// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ThinkingBlock from '../ThinkingBlock.tsx';

afterEach(cleanup);

describe('ThinkingBlock', () => {
  it('exposes a button with aria-expanded that toggles on click and keyboard', () => {
    render(<ThinkingBlock block={{ thinking: 'step one' }} />);

    const button = screen.getByRole('button', { name: 'Thinking...' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('step one')).toBeNull();

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('step one')).toBeTruthy();

    fireEvent.keyDown(button, { key: 'Enter' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('step one')).toBeNull();

    fireEvent.keyDown(button, { key: ' ' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('step one')).toBeTruthy();
  });
});
