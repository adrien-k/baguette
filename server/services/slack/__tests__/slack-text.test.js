/**
 * Pure Slack text helpers.
 */
import { describe, expect, it } from 'vitest';
import {
  extractAssistantText,
  isSlackDirectMessage,
  stripBotMention,
  toSlackMrkdwn,
} from '../slack-text.js';

describe('isSlackDirectMessage', () => {
  it('is true for 1:1 DMs, not channels or group DMs', () => {
    expect(isSlackDirectMessage({ channel_type: 'im', channel: 'D1' })).toBe(true);
    expect(isSlackDirectMessage({ channel: 'D1' })).toBe(true);
    expect(isSlackDirectMessage({ channel_type: 'channel', channel: 'C1' })).toBe(false);
    expect(isSlackDirectMessage({ channel_type: 'mpim', channel: 'G1' })).toBe(false);
    expect(isSlackDirectMessage({ channel: 'C1' })).toBe(false);
    expect(isSlackDirectMessage({})).toBe(false);
  });
});

describe('stripBotMention', () => {
  it('removes the bot mention only', () => {
    expect(stripBotMention('<@UBOT> fix <@UOTHER> bug', 'UBOT')).toBe('fix <@UOTHER> bug');
  });

  it('removes a mention that carries a label, and every occurrence', () => {
    expect(stripBotMention('<@UBOT|baguette> hi <@UBOT>', 'UBOT')).toBe('hi');
  });

  it('copes with missing text', () => {
    expect(stripBotMention(undefined, 'UBOT')).toBe('');
  });
});

describe('extractAssistantText', () => {
  it('joins the text blocks of a stored row and ignores thinking and tool calls', () => {
    const json = JSON.stringify({
      type: 'assistant',
      blocks: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Done.' },
        { type: 'tool_use', name: 'Bash' },
        { type: 'text', text: 'Bye.' },
      ],
    });
    expect(extractAssistantText(json)).toBe('Done.\nBye.');
  });

  it('reads SDK-shaped payloads and plain string content', () => {
    expect(
      extractAssistantText(JSON.stringify({ message: { content: [{ type: 'text', text: 'Hi' }] } }))
    ).toBe('Hi');
    expect(extractAssistantText(JSON.stringify({ content: '  spaced  ' }))).toBe('spaced');
  });

  it.each([
    ['tool-only rows', JSON.stringify({ blocks: [{ type: 'tool_use', name: 'Bash' }] })],
    ['invalid JSON', '{nope'],
    ['unexpected content', JSON.stringify({ blocks: 5 })],
    ['text blocks without text', JSON.stringify({ blocks: [{ type: 'text' }] })],
  ])('is empty for %s', (_name, json) => {
    expect(extractAssistantText(json)).toBe('');
  });
});

describe('toSlackMrkdwn', () => {
  it('converts headings, bold and links', () => {
    expect(toSlackMrkdwn('## Title\n**bold** [site](https://x.dev)')).toBe(
      '*Title*\n*bold* <https://x.dev|site>'
    );
  });

  it('leaves non-http links alone', () => {
    expect(toSlackMrkdwn('[x](javascript:alert)')).toBe('[x](javascript:alert)');
  });

  it('truncates very long replies and says so', () => {
    const text = toSlackMrkdwn('a'.repeat(5000));
    expect(text.length).toBeLessThan(3700);
    expect(text).toContain('truncated');
  });

  it('copes with missing text', () => {
    expect(toSlackMrkdwn(undefined)).toBe('');
  });
});

describe('buildUserTurnMessageJson', () => {
  it('stays the plain user turn without metadata', async () => {
    const { buildUserTurnMessageJson } = await import('../../feathers/message-create-fields.js');
    expect(JSON.parse(buildUserTurnMessageJson('hello'))).toEqual({
      type: 'user',
      message: { role: 'user', content: 'hello' },
    });
  });

  it('carries metadata that says where the message came from', async () => {
    const { buildUserTurnMessageJson } = await import('../../feathers/message-create-fields.js');
    const meta = { source: 'slack', slack: { user_id: 'U1' } };
    expect(JSON.parse(buildUserTurnMessageJson('hello', meta))).toEqual({
      type: 'user',
      source: 'slack',
      slack: { user_id: 'U1' },
      message: { role: 'user', content: 'hello' },
    });
  });

  it('never lets metadata replace the text the agent receives', async () => {
    const { buildUserTurnMessageJson } = await import('../../feathers/message-create-fields.js');
    const parsed = JSON.parse(buildUserTurnMessageJson('real', { message: { content: 'fake' } }));
    expect(parsed.message.content).toBe('real');
  });
});
