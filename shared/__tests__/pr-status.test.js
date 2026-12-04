import { describe, it, expect } from 'vitest';
import { isTerminalPrStatus } from '../pr-status.js';

describe('isTerminalPrStatus', () => {
  it('returns true for merged and closed', () => {
    expect(isTerminalPrStatus('merged')).toBe(true);
    expect(isTerminalPrStatus('closed')).toBe(true);
  });

  it('returns false for open states and empty values', () => {
    expect(isTerminalPrStatus('open')).toBe(false);
    expect(isTerminalPrStatus('draft')).toBe(false);
    expect(isTerminalPrStatus(null)).toBe(false);
    expect(isTerminalPrStatus(undefined)).toBe(false);
  });
});
