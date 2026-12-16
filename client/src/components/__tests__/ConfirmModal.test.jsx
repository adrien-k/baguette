// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ConfirmModal from '../ConfirmModal.jsx';
import {
  DANGER_BUTTON_CLASS,
  DANGER_BUTTON_SIZED,
  GHOST_BUTTON_CLASS,
  OK_BUTTON_SIZED,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';

afterEach(() => {
  cleanup();
});

function renderConfirm(props = {}) {
  const onConfirm = props.onConfirm ?? vi.fn();
  const onCancel = props.onCancel ?? vi.fn();
  render(
    <ConfirmModal
      title="Delete repository?"
      confirmLabel="Delete"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    >
      <p>This cannot be undone.</p>
    </ConfirmModal>
  );
  return { onConfirm, onCancel };
}

describe('ConfirmModal', () => {
  it('renders a labelled dialog through Modal', () => {
    renderConfirm();

    const dialog = screen.getByRole('dialog', { name: 'Delete repository?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Delete repository?' }).tagName).toBe('H3');
    expect(screen.getByText('This cannot be undone.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toBe(GHOST_BUTTON_CLASS);
    expect(screen.getByRole('button', { name: 'Close' }).getAttribute('aria-label')).toBe('Close');
  });

  it('uses the primary confirm style by default', () => {
    renderConfirm();
    expect(screen.getByRole('button', { name: 'Delete' }).className).toBe(PRIMARY_BUTTON_SIZED);
  });

  it('uses the danger confirm style', () => {
    renderConfirm({ variant: 'danger' });
    expect(screen.getByRole('button', { name: 'Delete' }).className).toBe(DANGER_BUTTON_SIZED);
    expect(DANGER_BUTTON_SIZED).toContain(DANGER_BUTTON_CLASS);
  });

  it('uses the ok confirm style', () => {
    renderConfirm({ variant: 'ok', confirmLabel: 'Merge' });
    expect(screen.getByRole('button', { name: 'Merge' }).className).toBe(OK_BUTTON_SIZED);
  });

  it('calls onConfirm and onCancel from the footer buttons', () => {
    const { onConfirm, onCancel } = renderConfirm();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('dismisses on Escape', () => {
    const { onCancel } = renderConfirm();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('disables cancel, confirm, close, and Escape while loading', () => {
    const { onConfirm, onCancel } = renderConfirm({ loading: true });

    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Delete' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('disables only confirm when confirmDisabled is set', () => {
    const { onConfirm, onCancel } = renderConfirm({ confirmDisabled: true });

    expect(screen.getByRole('button', { name: 'Delete' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when open is false', () => {
    renderConfirm({ open: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
