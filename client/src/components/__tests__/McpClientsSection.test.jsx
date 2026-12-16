// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  generateToken: vi.fn(),
  toastError: vi.fn(),
  repos: [],
}));

vi.mock('../../feathers.js', () => ({
  mcpClientsService: {
    find: mocks.find,
    create: mocks.create,
    patch: mocks.patch,
    remove: mocks.remove,
    generateToken: mocks.generateToken,
  },
}));

vi.mock('../../context/RepoContext.jsx', () => ({
  useRepoContext: () => ({
    repos: mocks.repos,
  }),
}));

vi.mock('../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import McpClientsSection from '../McpClientsSection.jsx';

function renderSection() {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  return render(<McpClientsSection />, { wrapper: QueryWrapper });
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.repos = [
    { id: 1, full_name: 'acme/one' },
    { id: 2, full_name: 'acme/two' },
  ];
  mocks.find.mockResolvedValue({
    data: [
      {
        id: 9,
        label: 'Cursor',
        allowed_repo_ids: [1],
        read_only: true,
        token_configured: true,
        endpoint: 'http://localhost/api/mcp',
      },
    ],
  });
});

describe('McpClientsSection', () => {
  it('lists clients with repo scope and read-only badge', async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText('Cursor')).toBeTruthy());
    expect(screen.getByText('MCP clients')).toBeTruthy();
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.getByText(/1 repository/)).toBeTruthy();
  });

  it('creates a client with selected repos and read-only', async () => {
    mocks.create.mockResolvedValue({
      id: 10,
      label: 'Claude Desktop',
      token: 'bgmcp_newtokenvalue1234567890',
      endpoint: 'http://localhost/api/mcp',
    });
    renderSection();
    await waitFor(() => expect(screen.getByText('Add client')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Add client' }));
    fireEvent.change(screen.getByPlaceholderText('Cursor'), {
      target: { value: 'Claude Desktop' },
    });
    fireEvent.click(screen.getByLabelText('Read only'));
    fireEvent.click(screen.getByLabelText('Selected repositories'));
    fireEvent.click(screen.getByLabelText('acme/two'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][0]).toEqual({
      label: 'Claude Desktop',
      allowed_repo_ids: [2],
      read_only: true,
    });
  });
});
