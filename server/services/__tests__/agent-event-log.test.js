import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentEventLogPath } from '../agent-event-log.js';
import { DATA_DIR } from '../../config.js';

describe('agentEventLogPath', () => {
  it('writes global logs under global-sessions/<id>/agent-events, not repos/', () => {
    const logPath = agentEventLogPath({
      sessionId: 42,
      sessionPath: 'repos',
      isGlobal: true,
      channel: 'chat',
      turnId: 7,
    });
    expect(logPath).toBe(
      path.join(DATA_DIR, 'global-sessions', '42', 'agent-events', 'chat-7.jsonl')
    );
    expect(
      logPath.endsWith(path.join('global-sessions', '42', 'agent-events', 'chat-7.jsonl'))
    ).toBe(true);
  });

  it('writes repo logs next to the worktree', () => {
    const logPath = agentEventLogPath({
      sessionId: 3,
      sessionPath: 'repos/acme/sessions/abc/worktree',
      channel: 'review',
      turnId: 2,
    });
    expect(logPath).toBe(
      path.join(DATA_DIR, 'repos', 'acme', 'sessions', 'abc', 'agent-events', 'review-2.jsonl')
    );
  });
});
