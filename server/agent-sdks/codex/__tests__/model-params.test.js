import { describe, it, expect } from 'vitest';
import {
  codexReasoningEffortFromModelParams,
  resolveCodexAgentModelParams,
} from '../model-params.js';

const models = [
  {
    id: 'gpt-5.3-codex',
    variants: [
      { is_default: false, params: [{ id: 'reasoning_effort', value: 'low' }] },
      { is_default: true, params: [{ id: 'reasoning_effort', value: 'medium' }] },
      { is_default: false, params: [{ id: 'reasoning_effort', value: 'high' }] },
    ],
  },
];

describe('codex model params', () => {
  it('reads reasoning_effort, reasoning, and effort', () => {
    expect(codexReasoningEffortFromModelParams([{ id: 'reasoning_effort', value: 'high' }])).toBe(
      'high'
    );
    expect(codexReasoningEffortFromModelParams([{ id: 'reasoning', value: 'low' }])).toBe('low');
    expect(codexReasoningEffortFromModelParams('[{"id":"effort","value":"xhigh"}]')).toBe('xhigh');
    expect(codexReasoningEffortFromModelParams(null)).toBeUndefined();
  });

  it('resolveCodexAgentModelParams keeps a stored effort and otherwise uses the default variant', () => {
    expect(
      resolveCodexAgentModelParams({
        models,
        modelId: 'gpt-5.3-codex',
        modelParams: [{ id: 'reasoning_effort', value: 'high' }],
      })
    ).toEqual([{ id: 'reasoning_effort', value: 'high' }]);

    expect(
      resolveCodexAgentModelParams({
        models,
        modelId: 'gpt-5.3-codex',
        modelParams: null,
      })
    ).toEqual([{ id: 'reasoning_effort', value: 'medium' }]);
  });
});
