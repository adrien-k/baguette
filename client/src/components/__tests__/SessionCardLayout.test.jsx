// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Pin } from 'lucide-react';
import SessionCardLayout from '../SessionCardLayout.jsx';

afterEach(cleanup);

describe('SessionCardLayout', () => {
  it('activates on Enter and Space and ignores nested button keydowns', () => {
    const onClick = vi.fn();
    const onPin = vi.fn();

    render(
      <SessionCardLayout
        title="Alpha session"
        onClick={onClick}
        actions={[{ icon: Pin, onClick: onPin, title: 'Pin' }]}
      />
    );

    const card = screen.getByRole('button', { name: /Alpha session/ });
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: ' ' });
    expect(onClick).toHaveBeenCalledTimes(2);

    const pin = screen.getByRole('button', { name: 'Pin' });
    fireEvent.keyDown(pin, { key: 'Enter' });
    fireEvent.keyDown(pin, { key: ' ' });
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onPin).not.toHaveBeenCalled();
  });
});
