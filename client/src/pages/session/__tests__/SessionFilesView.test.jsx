// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

vi.mock('../../../hooks/useGetSessionFiles.js', () => ({
  useGetSessionFiles: () => ({ files: [], loading: false }),
}));

vi.mock('../../../hooks/useSessionImages.js', () => ({
  useSessionImages: () => ({
    images: [
      {
        id: 9,
        session_id: 3,
        image_slug: 'shot-a',
        file_ext: '.png',
        alt_text: 'After screenshot',
      },
    ],
    loading: false,
    error: null,
  }),
}));

vi.mock('../../../context/CurrentUserContext.jsx', () => ({
  useCurrentUser: () => ({ currentUser: { id: 1 } }),
}));

vi.mock('../../../feathers.js', () => ({
  messagesService: { get: vi.fn() },
  sessionFilesService: { remove: vi.fn() },
  sessionImagesService: { remove: vi.fn() },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

import SessionFilesView from '../SessionFilesView.jsx';

afterEach(() => {
  cleanup();
});

describe('SessionFilesView media', () => {
  it('renders a Media section with a clickable vignette', () => {
    const queryClient = createTestQueryClient();
    const Wrapper = makeQueryClientWrapper(queryClient);

    render(
      <Wrapper>
        <MemoryRouter>
          <SessionFilesView session={{ id: 3, user_id: 1 }} />
        </MemoryRouter>
      </Wrapper>
    );

    expect(screen.getByRole('heading', { name: 'Media (1)' })).toBeTruthy();
    const img = screen.getByRole('img', { name: 'After screenshot' });
    expect(img.getAttribute('src')).toBe('/api/session-media/9/file');
    expect(img.closest('button')).toBeTruthy();
  });
});
