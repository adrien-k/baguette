// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AgentMessageComposer from '../AgentMessageComposer.jsx';

vi.mock('../SessionModelSelect.jsx', () => ({
  default: () => <div data-testid="model-select" />,
}));

function submitButton() {
  return screen.getAllByRole('button').find((button) => button.getAttribute('type') === 'submit');
}

describe('AgentMessageComposer', () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0', platform: 'MacIntel' },
      configurable: true,
    });
    if (!window.ResizeObserver) {
      window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
  });

  it('submits on Enter when skipForm embeds it in a parent form', () => {
    const onSubmit = vi.fn();
    render(
      <form>
        <AgentMessageComposer
          skipForm
          value="ship it"
          onChange={() => {}}
          onSubmit={onSubmit}
          submitLabel="Add builder"
          models={[]}
        />
      </form>
    );

    const submit = submitButton();
    expect(submit.textContent).toContain('Add builder');
    expect(submit.querySelector('kbd')).toBeNull();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', shiftKey: false });
    expect(onSubmit).toHaveBeenCalled();
  });

  it('shows a loader on the submit button while sending', () => {
    render(
      <AgentMessageComposer
        value="ship it"
        onChange={() => {}}
        onSubmit={() => {}}
        sending
        submitLabel="Add builder"
        models={[]}
      />
    );

    const submit = screen.getByRole('button', { name: 'Sending' });
    expect(submit.querySelector('.animate-spin')).toBeTruthy();
    expect(submit.textContent).not.toContain('Add builder');
  });
});
