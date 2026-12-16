// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const harness = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../../hooks/useAgentConfigs.js', () => ({
  useAgentConfigs: () => ({ configOptions: [], loading: false }),
}));
vi.mock('../../../hooks/useAgentConfigModels.js', () => ({
  useAgentConfigModels: () => ({ models: [{ id: 'm1', name: 'M1' }], stale: false }),
}));
vi.mock('../../../hooks/useSessionChatRecipes.js', () => ({
  useSessionChatRecipes: () => [],
}));
vi.mock('../../../hooks/useComposerSessionTodos.js', () => ({
  useComposerSessionTodos: () => ({ todos: [], loading: false }),
}));
vi.mock('../../../hooks/useSessionQueuedMessages.js', () => ({
  useSessionQueuedMessages: () => [],
}));
vi.mock('../../../hooks/useSessionLoops.js', () => ({
  useSessionLoops: () => [],
}));
vi.mock('../../../feathers.js', () => ({
  messagesService: { create: harness.create },
  agentsService: { stop: vi.fn() },
  sessionsService: { stop: vi.fn() },
  queuedMessagesService: { schedule: vi.fn(), remove: vi.fn(), patch: vi.fn() },
  loopsService: { create: vi.fn() },
}));
vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
  toastFeathersError: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../hooks/useFilterRoutes.js', () => ({
  useFilterRoutes: () => ({ loopEditUrl: (id) => `/loops/${id}` }),
}));
vi.mock('../../../components/FileAttachmentPicker.jsx', () => ({
  default: ({ children }) => children({ attachButton: null }),
}));
vi.mock('../../../components/AgentMessageComposer.jsx', () => ({
  default: ({ value, onChange, onSubmit, textareaId, placeholder, canSend }) => (
    <form onSubmit={onSubmit}>
      <textarea
        id={textareaId}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <button type="submit" disabled={!canSend}>
        Send
      </button>
    </form>
  ),
}));

import ChatComposerBar from '../ChatComposerBar.jsx';

afterEach(() => {
  cleanup();
  harness.create.mockClear();
});

describe('ChatComposerBar', () => {
  it('sends the composer draft as a user message', async () => {
    const QueryWrapper = makeQueryClientWrapper(createTestQueryClient());
    render(
      <MemoryRouter>
        <QueryWrapper>
          <ChatComposerBar
            session={{ id: 4, agent_sdk: 'claude', pr_status: 'open', auto_push: true }}
            activeAgent={{
              id: 2,
              name: 'Builder',
              agent_type: 'builder',
              status: 'idle',
              model: 'm1',
            }}
            agents={[]}
            readonly={false}
            isOwner
            showMessageComposer
            activeSubagent={false}
            isRunning={false}
            isProvisioning={false}
            agentDisplayName="Builder"
            runningAgentCount={0}
            agentUsageCostLabel={() => null}
            activeAgentCostLabel={null}
            onModelChange={vi.fn()}
          />
        </QueryWrapper>
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText('Message Builder...');
    fireEvent.change(input, { target: { value: 'Ship it' } });
    fireEvent.submit(input.closest('form'));

    await waitFor(() => {
      expect(harness.create).toHaveBeenCalled();
    });
    const payload = harness.create.mock.calls[0][0];
    expect(payload.session_id).toBe(4);
    expect(payload.type).toBe('user');
    expect(JSON.parse(payload.message_json).message.content).toBe('Ship it');
  });
});
