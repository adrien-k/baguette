// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../../feathers.js', () => ({
  secretsService: {
    find: (...args) => mocks.find(...args),
    create: (...args) => mocks.create(...args),
    patch: (...args) => mocks.patch(...args),
    remove: (...args) => mocks.remove(...args),
  },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import { SecretsTab } from '../SecretsTab.jsx';

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.find.mockResolvedValue({
    data: [{ id: 7, key: 'API_KEY', safeValue: 'sup••••••lue', user_id: 1 }],
  });
  mocks.patch.mockResolvedValue({ id: 7, key: 'API_KEY', safeValue: '••••••', user_id: 1 });
  mocks.create.mockResolvedValue({ id: 8, key: 'NEW', safeValue: '••••••', user_id: 1 });
});

describe('SecretsTab', () => {
  it('patches the key when the key field is blurred after a change', async () => {
    render(<SecretsTab scope="personal" />);

    const keyInput = await screen.findByDisplayValue('API_KEY');
    fireEvent.change(keyInput, { target: { value: 'NEW_KEY' } });
    fireEvent.blur(keyInput);

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(7, { key: 'NEW_KEY' });
    });
  });

  it('does not patch the key when it is unchanged', async () => {
    render(<SecretsTab scope="personal" />);

    const keyInput = await screen.findByDisplayValue('API_KEY');
    fireEvent.blur(keyInput);

    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it('patches the value through MaskedSecretInput after an edit', async () => {
    render(<SecretsTab scope="personal" />);

    const valueInput = await screen.findByPlaceholderText('(change to update)');
    fireEvent.focus(valueInput);
    fireEvent.change(valueInput, { target: { value: 'brand-new-secret' } });
    fireEvent.blur(valueInput);

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(7, { value: 'brand-new-secret' });
    });
  });

  it('does not patch the value on focus-then-blur without typing', async () => {
    render(<SecretsTab scope="personal" />);

    const valueInput = await screen.findByPlaceholderText('(change to update)');
    fireEvent.focus(valueInput);
    fireEvent.blur(valueInput);

    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
