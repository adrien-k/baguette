/**
 * Unit tests for expiring Slack account-link tokens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSlackToken, signSlackToken } from '../slack-auth.js';

const NOW_MS = 1_700_000_000_000;

afterEach(() => vi.useRealTimers());

describe('signSlackToken / readSlackToken', () => {
  it('round-trips a payload and rejects tampering or expiry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const token = signSlackToken({ kind: 'link', slack_app_id: 42, slack_user_id: 'U1' });
    expect(readSlackToken(token)).toMatchObject({
      kind: 'link',
      slack_app_id: 42,
      slack_user_id: 'U1',
    });

    const tampered = `${token.slice(0, 10)}${token[10] === 'A' ? 'B' : 'A'}${token.slice(11)}`;
    expect(readSlackToken(tampered)).toBeNull();
    expect(readSlackToken('not-a-token')).toBeNull();

    vi.advanceTimersByTime(31 * 60 * 1000);
    expect(readSlackToken(token)).toBeNull();
  });

  it('still accepts a token just before it expires', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const token = signSlackToken({ slack_app_id: 1, slack_user_id: 'U1' });
    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(readSlackToken(token)).toMatchObject({ slack_app_id: 1, slack_user_id: 'U1' });

    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(readSlackToken(token)).toBeNull();
  });
});
