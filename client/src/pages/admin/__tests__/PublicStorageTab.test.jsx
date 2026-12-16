// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../../feathers.js', () => ({
  publicStorageService: {
    get: (...args) => mocks.get(...args),
    patch: vi.fn(),
    test: vi.fn(),
    groom: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import PublicStorageTab from '../PublicStorageTab.jsx';

const STORAGE_ROW = {
  configured: false,
  secret_configured: false,
  endpoint_url: 'https://s3.example.com',
  bucket: 'images',
  region: 'us-east-1',
  access_key_id: 'AKIA',
  public_base_url: 'https://images.example.com',
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PublicStorageTab', () => {
  it('exits Loading… after a fetch failure and retries', async () => {
    mocks.get.mockRejectedValueOnce(new Error('storage down'));
    mocks.get.mockResolvedValueOnce(STORAGE_ROW);

    render(<PublicStorageTab />);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByText('Failed to load public storage.')).toBeTruthy();
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Failed to load public storage',
      expect.any(Error)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByDisplayValue('https://s3.example.com')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });
});
