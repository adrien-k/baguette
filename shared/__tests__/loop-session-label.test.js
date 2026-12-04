import { describe, it, expect } from 'vitest';
import { formatLoopSessionLabel, loopBaseTitle } from '../loop-session-label.js';

describe('loopBaseTitle', () => {
  it('prefers the loop name', () => {
    expect(loopBaseTitle({ name: 'Nightly deps', prompt: 'ignored' })).toBe('Nightly deps');
  });

  it('falls back to the first prompt line', () => {
    expect(loopBaseTitle({ prompt: 'Check dependencies\nSecond line' })).toBe('Check dependencies');
  });
});

describe('formatLoopSessionLabel', () => {
  it('uses the loop name for single-session loops', () => {
    expect(formatLoopSessionLabel({ name: 'Nightly deps', single_session: true }, 3)).toBe(
      'Nightly deps'
    );
  });

  it('adds a counter for multi-session loops', () => {
    expect(formatLoopSessionLabel({ name: 'Nightly deps', single_session: false }, 1)).toBe(
      'Nightly deps #1'
    );
    expect(formatLoopSessionLabel({ name: 'Nightly deps', single_session: false }, 4)).toBe(
      'Nightly deps #4'
    );
  });

  it('falls back when the loop has no name or prompt', () => {
    expect(formatLoopSessionLabel({ single_session: true })).toBe('Loop run');
    expect(formatLoopSessionLabel({ single_session: false }, 2)).toBe('Loop run #2');
  });

  it('uses the first prompt line when the loop has no name', () => {
    expect(formatLoopSessionLabel({ prompt: 'Audit deps', single_session: false }, 1)).toBe(
      'Audit deps #1'
    );
  });
});
