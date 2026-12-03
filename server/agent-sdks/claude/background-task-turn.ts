import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/** Window for optional follow-up SDK messages after the last background task ends post-result. */
export const POST_RESULT_CONTINUATION_MS = 60_000;

const TERMINAL_TASK_NOTIFICATION_STATUSES = new Set([
  'completed',
  'failed',
  'error',
  'stopped',
  'killed',
  'cancelled',
]);

export type ClaudeTaskStartedMessage = SDKMessage & {
  ambient?: boolean;
  task_id?: string;
  is_backgrounded?: boolean;
};

export function isTerminalTaskNotificationStatus(status: string | undefined): boolean {
  return status != null && TERMINAL_TASK_NOTIFICATION_STATUSES.has(status);
}

export function shouldTrackClaudeBackgroundTaskStart(message: ClaudeTaskStartedMessage): boolean {
  if (message.ambient) return false;
  if (!message.task_id) return false;
  if (message.is_backgrounded === false) return false;
  return true;
}

export function shouldTrackClaudeBackgroundTaskUpdate(
  subtype: string | undefined,
  taskId: string | undefined,
  patch: { is_backgrounded?: boolean } | undefined
): boolean {
  return subtype === 'task_updated' && taskId != null && patch?.is_backgrounded === true;
}

export type ClaudePromptStreamBreakState = {
  turnComplete: boolean;
  awaitingStreamContinuation: boolean;
  continuationDeadline: number | null;
  successfulResultCount: number;
  now: number;
};

/**
 * The Claude SDK may emit a successful `result` while local_bash background work is still running.
 * Baguette ends the turn on that result instead of holding status `running` until a late
 * `task_notification` (which can be tens of minutes for background shell caps).
 */
export function shouldBreakClaudePromptStream(state: ClaudePromptStreamBreakState): boolean {
  if (!state.turnComplete) return false;
  if (state.successfulResultCount >= 2) return true;
  if (state.awaitingStreamContinuation) {
    return state.continuationDeadline != null && state.now >= state.continuationDeadline;
  }
  return true;
}
