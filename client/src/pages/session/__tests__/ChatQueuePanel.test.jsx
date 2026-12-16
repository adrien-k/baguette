// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const harness = vi.hoisted(() => ({
  findQueue: vi.fn(),
  findLoops: vi.fn(),
  removeQueue: vi.fn(),
  patchQueue: vi.fn(),
  removeLoop: vi.fn(),
}));

vi.mock('../../../feathers.js', () => ({
  queuedMessagesService: {
    find: harness.findQueue,
    remove: harness.removeQueue,
    patch: harness.patchQueue,
  },
  loopsService: { find: harness.findLoops, remove: harness.removeLoop },
}));
vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
  toastFeathersError: vi.fn(),
}));
vi.mock('../../../hooks/useFilterRoutes.js', () => ({
  useFilterRoutes: () => ({ loopEditUrl: (id) => `/loops/${id}` }),
}));
vi.mock('../../../components/chat/QueuedScheduledDrawer.tsx', () => ({
  default: ({ queue, onDelete, onSendNow }) => (
    <div>
      {queue.map((item) => (
        <div key={item.id}>
          <button type="button" onClick={() => onDelete(item.id)}>
            Delete {item.id}
          </button>
          <button type="button" onClick={() => onSendNow(item)}>
            Send now {item.id}
          </button>
        </div>
      ))}
    </div>
  ),
}));

import ChatQueuePanel from '../ChatQueuePanel.jsx';

const queued = {
  id: 3,
  agent_id: 1,
  session_id: 4,
  message_json: JSON.stringify({ type: 'user', content: 'hello queue' }),
};

afterEach(() => {
  cleanup();
  harness.findQueue.mockReset();
  harness.findLoops.mockReset();
  harness.removeQueue.mockReset();
});

function renderPanel(sendMessage) {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  return render(
    <MemoryRouter>
      <QueryWrapper>
        <ChatQueuePanel
          visible
          session={{ id: 4 }}
          activeAgent={{ id: 1 }}
          expanded
          onExpandedChange={() => {}}
          sendMessage={sendMessage}
        />
      </QueryWrapper>
    </MemoryRouter>
  );
}

describe('ChatQueuePanel', () => {
  it('deletes a queued message and can send it now', async () => {
    harness.findQueue.mockResolvedValue({ data: [queued] });
    harness.findLoops.mockResolvedValue({ data: [] });
    harness.removeQueue.mockResolvedValue({});
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    renderPanel(sendMessage);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Delete 3' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete 3' }));
    await waitFor(() => {
      expect(harness.removeQueue).toHaveBeenCalledWith(3);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send now 3' }));
    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(queued.message_json, {
        force: true,
        model: undefined,
        model_params: undefined,
      });
    });
  });
});
