// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ChatMessage from '../ChatMessage.tsx';

afterEach(() => {
  cleanup();
});

describe('ChatMessage context clear', () => {
  it('renders a context-cleared status and a placeholder for the carried assistant message', () => {
    const { rerender } = render(
      <ChatMessage
        message={{ id: 1, type: 'system', subtype: 'status', status: 'Context cleared' }}
      />
    );
    expect(screen.getByText('Context cleared')).toBeTruthy();

    rerender(
      <ChatMessage
        message={{
          id: 2,
          type: 'system',
          subtype: 'carried_assistant',
          status: 'Previous assistant message',
          source_message_id: 9,
        }}
      />
    );
    expect(screen.getByText('Previous assistant message')).toBeTruthy();
    expect(screen.queryByText('I updated the lockfile.')).toBeNull();
  });
});
