import { describe, it, expect } from 'vitest';
import { integrationDisplayName } from '../integrationDisplay.js';

describe('integrationDisplayName', () => {
  it('prefers the stored name', () => {
    expect(integrationDisplayName({ type: 'slack', name: 'Acme' })).toBe('Acme');
    expect(integrationDisplayName({ type: 'telegram', name: 'Ops bot' })).toBe('Ops bot');
  });

  it('falls back to Slack or Telegram from type when the name is missing', () => {
    expect(integrationDisplayName({ type: 'slack' })).toBe('Slack');
    expect(integrationDisplayName({ type: 'telegram' })).toBe('Telegram');
    expect(integrationDisplayName(null)).toBe('Telegram');
  });
});
