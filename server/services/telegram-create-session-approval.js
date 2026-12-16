/**
 * Interactive Telegram inline-keyboard support for `CreateSession` approvals.
 */
import { applyCreateSessionApproval } from './create-session-approval.js';
import {
  describeCreateSessionOutcome,
  formatCreateSessionApprovalText,
} from './messaging/turn-approval-extractors.js';
import { createTelegramApprovalHandler } from './telegram-approval-factory.js';

const handler = createTelegramApprovalHandler({
  callbackPrefix: 'cs',
  idPrefix: 'cs',
  decisions: ['approve', 'reject'],
  buttons: [
    { decision: 'approve', text: '✅ Approve' },
    { decision: 'reject', text: '❌ Reject' },
  ],
  logLabel: 'CreateSession',
  formatText: (data, sessionUrl) => formatCreateSessionApprovalText(data, sessionUrl),
  defaultError: 'Failed to create session',
  async resolve({ app, session, entry, decision }) {
    const result = await applyCreateSessionApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
    const described = describeCreateSessionOutcome(result);
    return {
      ...described,
      result: {
        action: 'create_session_resolved',
        session_id: entry.sessionId,
        request_id: entry.requestId,
        approval_outcome: result.approval_outcome,
        created_session_id: result.session_id ?? null,
      },
    };
  },
  failureResult(entry) {
    return {
      action: 'create_session_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: 'failed',
      created_session_id: null,
    };
  },
});

export const parseCreateSessionCallbackData = handler.parseCallbackData;
export const resetTelegramCreateSessionApprovalStateForTests = handler.resetForTests;
export const sendCreateSessionApprovalToTelegram = handler.send;
export const handleCreateSessionCallbackQuery = handler.handle;
