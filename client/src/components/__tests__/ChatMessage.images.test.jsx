// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const findMock = vi.hoisted(() => vi.fn());

vi.mock('../../feathers.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sessionImagesService: { ...actual.sessionImagesService, find: findMock },
  };
});

import ChatMessage from '../ChatMessage.tsx';

afterEach(() => {
  cleanup();
  findMock.mockReset();
});

describe('ChatMessage session image placeholders', () => {
  it('resolves {{image:<slug>}} placeholders in assistant messages', async () => {
    findMock.mockResolvedValue({
      data: [
        {
          id: 42,
          session_id: 7,
          image_slug: 'shot-1',
          file_ext: '.png',
          alt_text: 'Rendered preview',
          github_url: null,
        },
      ],
      total: 1,
    });

    const queryClient = createTestQueryClient();
    const Wrapper = makeQueryClientWrapper(queryClient);

    render(
      <Wrapper>
        <ChatMessage
          sessionId={7}
          message={{
            id: 101,
            type: 'assistant',
            blocks: [
              {
                type: 'text',
                text: 'Here is the preview:\n\n{{media:shot-1}}',
              },
            ],
          }}
        />
      </Wrapper>
    );

    const img = await waitFor(() => screen.getByRole('img', { name: 'Rendered preview' }));
    expect(img.getAttribute('src')).toBe(`${window.location.origin}/api/session-media/42/file`);
    expect(findMock).toHaveBeenCalledWith({
      query: { session_id: 7, $limit: 100, $skip: 0 },
    });

    fireEvent.click(img.closest('button'));
    const dialog = screen.getByRole('dialog', { name: 'Rendered preview' });
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(
      `${window.location.origin}/api/session-media/42/file`
    );
  });

  it('does not query sessionImagesService when message has no image placeholders', () => {
    render(
      <ChatMessage
        sessionId={7}
        message={{
          id: 102,
          type: 'assistant',
          blocks: [{ type: 'text', text: 'Plain assistant reply.' }],
        }}
      />
    );

    expect(screen.getByText('Plain assistant reply.')).toBeTruthy();
    expect(findMock).not.toHaveBeenCalled();
  });
});
