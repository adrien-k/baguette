import { describe, expect, it } from 'vitest';
import {
  isTerminalTaskNotificationStatus,
  shouldBreakClaudePromptStream,
  shouldTrackClaudeBackgroundTaskStart,
  shouldTrackClaudeBackgroundTaskUpdate,
} from '../background-task-turn.ts';

describe('isTerminalTaskNotificationStatus', () => {
  it('treats stopped and killed as terminal', () => {
    expect(isTerminalTaskNotificationStatus('stopped')).toBe(true);
    expect(isTerminalTaskNotificationStatus('killed')).toBe(true);
    expect(isTerminalTaskNotificationStatus('completed')).toBe(true);
    expect(isTerminalTaskNotificationStatus('running')).toBe(false);
    expect(isTerminalTaskNotificationStatus(undefined)).toBe(false);
  });
});

describe('shouldTrackClaudeBackgroundTaskStart', () => {
  it('skips foreground and ambient tasks', () => {
    expect(
      shouldTrackClaudeBackgroundTaskStart({
        type: 'system',
        task_id: 'a',
        is_backgrounded: false,
      })
    ).toBe(false);
    expect(
      shouldTrackClaudeBackgroundTaskStart({
        type: 'system',
        ambient: true,
        task_id: 'a',
        is_backgrounded: true,
      })
    ).toBe(false);
    expect(
      shouldTrackClaudeBackgroundTaskStart({
        type: 'system',
        task_id: 'a',
        is_backgrounded: true,
      })
    ).toBe(true);
  });
});

describe('shouldTrackClaudeBackgroundTaskUpdate', () => {
  it('tracks task_updated when a shell is moved to the background', () => {
    expect(
      shouldTrackClaudeBackgroundTaskUpdate('task_updated', 'byy', { is_backgrounded: true })
    ).toBe(true);
    expect(shouldTrackClaudeBackgroundTaskUpdate('task_updated', 'byy', {})).toBe(false);
  });
});

describe('shouldBreakClaudePromptStream', () => {
  const base = {
    turnComplete: true,
    awaitingStreamContinuation: false,
    continuationDeadline: null,
    successfulResultCount: 1,
    now: 1_000,
  };

  it('waits while turn is incomplete', () => {
    expect(shouldBreakClaudePromptStream({ ...base, turnComplete: false })).toBe(false);
  });

  it('breaks after the first successful result', () => {
    expect(shouldBreakClaudePromptStream(base)).toBe(true);
  });

  it('breaks after post-result continuation deadline', () => {
    expect(
      shouldBreakClaudePromptStream({
        ...base,
        awaitingStreamContinuation: true,
        continuationDeadline: 5_000,
        now: 5_001,
      })
    ).toBe(true);
  });

  it('keeps streaming during post-result continuation before the deadline', () => {
    expect(
      shouldBreakClaudePromptStream({
        ...base,
        awaitingStreamContinuation: true,
        continuationDeadline: 5_000,
        now: 4_000,
      })
    ).toBe(false);
  });

  it('breaks after a second successful result in continuation', () => {
    expect(shouldBreakClaudePromptStream({ ...base, successfulResultCount: 2 })).toBe(true);
  });
});
