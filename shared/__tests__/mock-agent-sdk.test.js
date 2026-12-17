import { describe, expect, it } from 'vitest';

import { CARRIED_ASSISTANT_PROMPT_HEADING } from '../context-cleared.js';
import {
  MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT,
  MOCK_E2E_CREATE_PLAN_PROMPT,
  MOCK_E2E_FULL_TURN_PROMPT,
  MOCK_E2E_LOOP_CONTEXT_FALLBACK_REPLY,
  MOCK_E2E_LOOP_CONTEXT_PROMPT,
  MOCK_E2E_SLOW_TURN_PROMPT,
  mockAgentCommandsMessage,
  mockAgentScenarioForPrompt,
  mockLoopContextReply,
} from '../mock-agent-sdk.js';

describe('mockAgentScenarioForPrompt', () => {
  it('distinguishes non-interactive plan from interactive plan-create', () => {
    expect(mockAgentScenarioForPrompt(MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT)).toBe(
      'plan-create-non-interactive'
    );
    expect(mockAgentScenarioForPrompt(MOCK_E2E_CREATE_PLAN_PROMPT)).toBe('plan-create');
  });

  it('repeats the loop initial message, then the carried assistant text', () => {
    const seed = 'E2E loop seed alpha';
    const stored = `${seed}\n\n${MOCK_E2E_LOOP_CONTEXT_PROMPT}`;
    expect(mockAgentScenarioForPrompt(stored)).toBe('loop-context');
    expect(mockAgentScenarioForPrompt(MOCK_E2E_LOOP_CONTEXT_PROMPT)).toBe('loop-context');
    expect(mockLoopContextReply(stored, stored)).toBe(seed);
    const carried = `The conversation context was cleared.\n\n${CARRIED_ASSISTANT_PROMPT_HEADING}\n${seed}\n\n${MOCK_E2E_LOOP_CONTEXT_PROMPT}`;
    expect(mockLoopContextReply(carried, MOCK_E2E_LOOP_CONTEXT_PROMPT)).toBe(seed);
    expect(mockLoopContextReply(MOCK_E2E_LOOP_CONTEXT_PROMPT, MOCK_E2E_LOOP_CONTEXT_PROMPT)).toBe(
      MOCK_E2E_LOOP_CONTEXT_FALLBACK_REPLY
    );
  });

  it('matches gitpush approval outcome prompts without running full tool tour', () => {
    expect(mockAgentScenarioForPrompt('GitPush approval resolved.\nOutcome: pushed.')).toBe(
      'gitpush-outcome'
    );
    expect(mockAgentScenarioForPrompt('CreateSession approval resolved.\nOutcome: created.')).toBe(
      'create-session-outcome'
    );
  });

  it('matches Run the plan follow-ups with or without a plan ref', () => {
    expect(mockAgentScenarioForPrompt('Proceed with the plan.')).toBe('plan-run');
    expect(mockAgentScenarioForPrompt('Proceed with plan #3.')).toBe('plan-run');
  });

  it('defaults to commands list and requires explicit prompt for full tool tour', () => {
    expect(mockAgentScenarioForPrompt('Hello mock agent')).toBe('commands');
    expect(mockAgentScenarioForPrompt('')).toBe('commands');
    expect(mockAgentScenarioForPrompt(MOCK_E2E_FULL_TURN_PROMPT)).toBe('full');
    expect(mockAgentScenarioForPrompt(MOCK_E2E_SLOW_TURN_PROMPT)).toBe('slow');
    expect(mockAgentCommandsMessage()).toContain(MOCK_E2E_FULL_TURN_PROMPT);
  });
});
