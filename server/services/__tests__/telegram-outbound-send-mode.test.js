import { describe, it, expect } from 'vitest';
import {
  inferTelegramOutboundSendMode,
  telegramOutboundSendModeFromSession,
} from '../telegram-outbound-send-mode.js';

describe('inferTelegramOutboundSendMode', () => {
  it('defaults conversational prompts to all_messages', () => {
    expect(inferTelegramOutboundSendMode('Build a landing page')).toBe('all_messages');
    expect(inferTelegramOutboundSendMode('What sessions are open?')).toBe('all_messages');
    expect(inferTelegramOutboundSendMode('')).toBe('all_messages');
  });

  it('detects sparse-notify intent as mcp', () => {
    expect(
      inferTelegramOutboundSendMode(
        'Check all open sessions and send me a message if something needs my attention'
      )
    ).toBe('mcp');
    expect(inferTelegramOutboundSendMode('Let me know if anything is blocked')).toBe('mcp');
    expect(inferTelegramOutboundSendMode('Only notify me when a PR is failing')).toBe('mcp');
    expect(inferTelegramOutboundSendMode("Don't reply unless something is on fire")).toBe('mcp');
  });
});

describe('telegramOutboundSendModeFromSession', () => {
  it('reads outbound_send_mode from integration context', () => {
    expect(
      telegramOutboundSendModeFromSession({
        integration_context_json: JSON.stringify({ outbound_send_mode: 'mcp' }),
      })
    ).toBe('mcp');
    expect(
      telegramOutboundSendModeFromSession({
        integration_context_json: JSON.stringify({ chat_id: '1' }),
      })
    ).toBe('all_messages');
  });
});
