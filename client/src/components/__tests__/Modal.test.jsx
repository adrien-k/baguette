// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import Modal, { ModalActions, ModalHeader } from '../Modal.jsx';

afterEach(() => {
  cleanup();
});

describe('Modal', () => {
  it('exposes dialog semantics labelled by the header', () => {
    render(
      <Modal>
        <ModalHeader title="Delete repository?" onClose={vi.fn()} />
      </Modal>
    );

    const dialog = screen.getByRole('dialog', { name: 'Delete repository?' });
    const heading = screen.getByRole('heading', { name: 'Delete repository?' });

    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(heading.tagName).toBe('H3');
  });

  it('names the icon-only header control Close', () => {
    render(
      <Modal>
        <ModalHeader title="Edit skill" onClose={vi.fn()} />
      </Modal>
    );

    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.getAttribute('type')).toBe('button');
  });

  it('calls onClose from Modal when Escape is pressed', () => {
    const onClose = vi.fn();
    render(
      <Modal onClose={onClose}>
        <ModalHeader title="Schedule time" />
        <ModalActions>
          <button type="button">Save</button>
        </ModalActions>
      </Modal>
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose from ModalHeader when Escape is pressed', () => {
    const onClose = vi.fn();
    render(
      <Modal>
        <ModalHeader title="Remove skill?" onClose={onClose} />
      </Modal>
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not call onClose on Escape when Modal disabled is true', () => {
    const onClose = vi.fn();
    render(
      <Modal onClose={onClose} disabled>
        <ModalHeader title="Saving…" onClose={onClose} />
      </Modal>
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not call onClose on Escape when ModalHeader disabled is true', () => {
    const onClose = vi.fn();
    render(
      <Modal>
        <ModalHeader title="Saving…" onClose={onClose} disabled />
      </Modal>
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not call onClose on Escape when dismissible is false', () => {
    const onClose = vi.fn();
    render(
      <Modal onClose={onClose} dismissible={false}>
        <ModalHeader title="Busy" onClose={onClose} />
      </Modal>
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(true);
  });

  it('invokes the header onClose when Close is clicked', () => {
    const onClose = vi.fn();
    render(
      <Modal>
        <ModalHeader title="Archive session?" onClose={onClose} />
      </Modal>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('moves focus into the dialog and restores it when closed', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          {open ? (
            <Modal onClose={() => setOpen(false)}>
              <ModalHeader title="Push commits" onClose={() => setOpen(false)} />
              <button type="button">Confirm</button>
            </Modal>
          ) : null}
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Push commits' });
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('calls onBackdropClick when the scrim is clicked', () => {
    const onBackdropClick = vi.fn();
    render(
      <Modal onBackdropClick={onBackdropClick} backdropClassName="bg-black/85">
        <ModalHeader title="Preview" />
        <p>Image</p>
      </Modal>
    );

    const dialog = screen.getByRole('dialog', { name: 'Preview' });
    expect(dialog.parentElement.parentElement.className).toContain('bg-black/85');

    fireEvent.click(dialog.parentElement);
    expect(onBackdropClick).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog);
    expect(onBackdropClick).toHaveBeenCalledTimes(1);
  });

  it('does not call onBackdropClick when disabled', () => {
    const onBackdropClick = vi.fn();
    render(
      <Modal onBackdropClick={onBackdropClick} disabled>
        <ModalHeader title="Busy" />
      </Modal>
    );

    fireEvent.click(screen.getByRole('dialog').parentElement);
    expect(onBackdropClick).not.toHaveBeenCalled();
  });
});
