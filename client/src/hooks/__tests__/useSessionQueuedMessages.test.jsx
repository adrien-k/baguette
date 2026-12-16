// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
}));

vi.mock('../../feathers.js', () => ({
  queuedMessagesService: { find: mocks.find },
}));
vi.mock('../../utils/toastError.jsx', () => ({ toastError: vi.fn() }));

import { toastError } from '../../utils/toastError.jsx';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { useSessionQueuedMessages } from '../useSessionQueuedMessages.js';

afterEach(() => {
  cleanup();
  mocks.find.mockReset();
  toastError.mockClear();
});

describe('useSessionQueuedMessages', () => {
  it('loads the session queue oldest-first', async () => {
    mocks.find.mockResolvedValue({ data: [{ id: 1, session_id: 4 }] });
    const { result } = renderHook(() => useSessionQueuedMessages(4), {
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    await waitFor(() => expect(result.current).toEqual([{ id: 1, session_id: 4 }]));
    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ session_id: 4, $sort: { created_at: 1 } }),
      })
    );
  });

  it('toasts a failed load', async () => {
    mocks.find.mockRejectedValue(new Error('queue down'));
    renderHook(() => useSessionQueuedMessages(4), {
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    });
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Failed to load queued messages', expect.any(Error))
    );
  });
});
