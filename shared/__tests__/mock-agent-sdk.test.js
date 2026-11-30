import { describe, expect, it } from 'vitest';

import {
  MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT,
  MOCK_E2E_CREATE_PLAN_PROMPT,
  mockAgentScenarioForPrompt,
} from '../mock-agent-sdk.js';

describe('mockAgentScenarioForPrompt', () => {
  it('distinguishes non-interactive plan from interactive plan-create', () => {
    expect(mockAgentScenarioForPrompt(MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT)).toBe(
      'plan-create-non-interactive'
    );
    expect(mockAgentScenarioForPrompt(MOCK_E2E_CREATE_PLAN_PROMPT)).toBe('plan-create');
  });

  it('matches gitpush approval outcome prompts without running full tool tour', () => {
    expect(mockAgentScenarioForPrompt('GitPush approval resolved.\nOutcome: pushed.')).toBe(
      'gitpush-outcome'
    );
    expect(mockAgentScenarioForPrompt('CreateSession approval resolved.\nOutcome: created.')).toBe(
      'create-session-outcome'
    );
  });
});
