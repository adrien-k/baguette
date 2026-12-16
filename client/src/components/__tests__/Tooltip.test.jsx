// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Tooltip from '../Tooltip.jsx';

afterEach(cleanup);

describe('Tooltip', () => {
  it('opens on keyboard focus, dismisses on Escape, and does not mount closed content', () => {
    render(
      <Tooltip content="Shortcut hint">
        <button type="button">Trigger</button>
      </Tooltip>
    );

    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(screen.queryByText('Shortcut hint')).toBeNull();

    const trigger = screen.getByRole('button', { name: 'Trigger' });
    trigger.focus();
    fireEvent.focus(trigger);

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('Shortcut hint');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(screen.queryByText('Shortcut hint')).toBeNull();
  });
});
