// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
}));

vi.mock('../../feathers.js', () => ({
  loopsService: { find: mocks.find },
}));
vi.mock('../../utils/toastError.jsx', () => ({ toastError: vi.fn() }));

import { toastError } from '../../utils/toastError.jsx';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { useSessionLoops } from '../useSessionLoops.js';

afterEach(() => {
  cleanup();
  mocks.find.mockReset();
  toastError.mockClear();
});

describe('useSessionLoops', () => {
  it('loads tied loops and toasts failures', async () => {
    mocks.find.mockResolvedValueOnce({ data: [{ id: 3, session_id: 8 }] });
    const { result, rerender } = renderHook((id) => useSessionLoops(id), {
      initialProps: 8,
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    await waitFor(() => expect(result.current).toEqual([{ id: 3, session_id: 8 }]));
    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ session_id: 8, single_session: true }),
      })
    );

    mocks.find.mockRejectedValueOnce(new Error('nope'));
    rerender(9);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Failed to load tied loops', expect.any(Error))
    );
  });

  it('returns an empty list without fetching when there is no session', async () => {
    const { result } = renderHook(() => useSessionLoops(null), {
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    expect(result.current).toEqual([]);
    expect(mocks.find).not.toHaveBeenCalled();
  });
});
