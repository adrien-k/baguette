import { describe, expect, it } from 'vitest';
import { opencodeInferenceProbeHeaders } from '../opencode-probe-headers.js';

describe('opencodeInferenceProbeHeaders', () => {
  it('adds a session header for OpenCode Zen and Go hosts', () => {
    const go = opencodeInferenceProbeHeaders('https://opencode.ai/inference/go/openai/v1');
    const zen = opencodeInferenceProbeHeaders('https://opencode.ai/inference/anthropic');
    expect(go['x-opencode-session']).toMatch(/^baguette-probe-/);
    expect(zen['x-opencode-session']).toMatch(/^baguette-probe-/);
  });

  it('returns undefined for other hosts', () => {
    expect(opencodeInferenceProbeHeaders('https://api.anthropic.com')).toBeUndefined();
    expect(opencodeInferenceProbeHeaders('')).toBeUndefined();
  });
});
