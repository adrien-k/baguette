import { describe, expect, it } from 'vitest';

import { ok } from '../../server/services/baguette-mcp-tool-result.js';
import {
  baguettePlanToolIsInteractive,
  baguetteToolPausesForUserAfterSuccess,
} from '../baguette-mcp-tool-names.js';

describe('baguettePlanToolIsInteractive', () => {
  it('defaults to interactive', () => {
    expect(baguettePlanToolIsInteractive(undefined)).toBe(true);
    expect(baguettePlanToolIsInteractive({})).toBe(true);
    expect(baguettePlanToolIsInteractive({ interactive: true })).toBe(true);
  });

  it('is non-interactive when interactive is false', () => {
    expect(baguettePlanToolIsInteractive({ interactive: false })).toBe(false);
  });

  it('reads nested Codex arguments.interactive', () => {
    expect(
      baguettePlanToolIsInteractive({
        tool: 'CreatePlan',
        arguments: { interactive: false, markdown: '# x' },
      })
    ).toBe(false);
    expect(
      baguettePlanToolIsInteractive({
        tool: 'CreatePlan',
        arguments: { markdown: '# x' },
      })
    ).toBe(true);
  });
});

describe('baguetteToolPausesForUserAfterSuccess', () => {
  it('still pauses for AskUserQuestions', () => {
    expect(baguetteToolPausesForUserAfterSuccess('AskUserQuestions', {})).toBe(true);
  });

  it('pauses for CreatePlan by default', () => {
    expect(baguetteToolPausesForUserAfterSuccess('CreatePlan', { markdown: '# x' })).toBe(true);
    expect(baguetteToolPausesForUserAfterSuccess('mcp__baguette__CreatePlan', {})).toBe(true);
  });

  it('does not pause for CreatePlan and EditPlan when interactive is false', () => {
    expect(
      baguetteToolPausesForUserAfterSuccess('CreatePlan', { markdown: '# x', interactive: false })
    ).toBe(false);
    expect(
      baguetteToolPausesForUserAfterSuccess('EditPlan', {
        patches: [{ old_string: 'a', new_string: 'b' }],
        interactive: false,
      })
    ).toBe(false);
  });

  it('ignores non turn-ending tools', () => {
    expect(baguetteToolPausesForUserAfterSuccess('ListTodos', {})).toBe(false);
  });

  it('pauses for GitPush when approval is requested', () => {
    const result = ok({ approval_requested: true, request_id: 'req-1' });
    expect(baguetteToolPausesForUserAfterSuccess('GitPush', {}, result)).toBe(true);
    expect(baguetteToolPausesForUserAfterSuccess('mcp__baguette__GitPush', {}, result)).toBe(true);
  });

  it('does not pause for GitPush on immediate push', () => {
    const result = ok({ branch: 'feature' });
    expect(baguetteToolPausesForUserAfterSuccess('GitPush', {}, result)).toBe(false);
  });

  it('pauses for RequestMcpServer when approval is requested', () => {
    const result = ok({ approval_requested: true, request_id: 'req-mcp' });
    expect(baguetteToolPausesForUserAfterSuccess('RequestMcpServer', {}, result)).toBe(true);
    expect(
      baguetteToolPausesForUserAfterSuccess('mcp__baguette__RequestMcpServer', {}, result)
    ).toBe(true);
    const attached = ok({ already_attached: true, session_enabled: true });
    expect(baguetteToolPausesForUserAfterSuccess('RequestMcpServer', {}, attached)).toBe(false);
  });

  it('pauses for CreateSession and CreateSessionMessage when approval is requested', () => {
    const result = ok({ approval_requested: true, request_id: 'req-2' });
    expect(baguetteToolPausesForUserAfterSuccess('CreateSession', {}, result)).toBe(true);
    expect(baguetteToolPausesForUserAfterSuccess('mcp__baguette__CreateSession', {}, result)).toBe(
      true
    );
    expect(baguetteToolPausesForUserAfterSuccess('CreateSessionMessage', {}, result)).toBe(true);
    expect(
      baguetteToolPausesForUserAfterSuccess('mcp__baguette__CreateSessionMessage', {}, result)
    ).toBe(true);
  });

  it('does not pause for CreateSession or CreateSessionMessage on immediate execution', () => {
    expect(
      baguetteToolPausesForUserAfterSuccess(
        'CreateSession',
        {},
        ok({ sessionId: 42, sessionPath: '/sessions/42' })
      )
    ).toBe(false);
    expect(
      baguetteToolPausesForUserAfterSuccess(
        'CreateSessionMessage',
        {},
        ok({ message_id: 99, session_id: 2 })
      )
    ).toBe(false);
  });
});
