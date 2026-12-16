/**
 * Interactive Telegram inline-keyboard support for CreateAgentMessage /
 * CreateSessionMessage cross-session approvals.
 */
import { truncatePromptText } from './messaging/pending-prompt-store.js';
import { resolveMcpActionApproval } from './session-action-approval.js';
import { createTelegramApprovalHandler } from './telegram-approval-factory.js';

function formatSessionActionApprovalText(data, _sessionUrl, payload) {
  const tool = payload?.tool;
  const lines = [`${tool} approval requested`, ''];
  const summary = truncatePromptText(data.summary);
  if (summary) lines.push(`• Action: ${summary}`);
  if (data.target_session_id != null) {
    const label =
      typeof data.target_session_label === 'string' && data.target_session_label.trim()
        ? ` (${data.target_session_label.trim()})`
        : '';
    lines.push(`• Target session: #${data.target_session_id}${label}`);
  }
  if (payload?.sessionUrl) lines.push('', payload.sessionUrl);
  return lines.join('\n');
}

function describedActionOutcome(result) {
  const outcome = result?.outcome;
  if (result?.patched === false) {
    return {
      statusLine: `✓ Already resolved (${outcome})`,
      answerText: 'Already resolved',
      outcome,
    };
  }
  if (outcome === 'approved') {
    return { statusLine: '✓ Accepted', answerText: 'Action accepted', outcome };
  }
  if (outcome === 'denied') {
    return { statusLine: '✗ Denied', answerText: 'Action denied', outcome };
  }
  if (outcome === 'failed') {
    const errMsg = result?.error || 'Action execution failed';
    return {
      statusLine: `⚠️ Failed: ${errMsg}`,
      answerText: errMsg,
      showAlert: true,
      outcome,
    };
  }
  return {
    statusLine: `⚠️ ${outcome || 'Unknown outcome'}`,
    answerText: 'Resolved',
    outcome,
  };
}

const handler = createTelegramApprovalHandler({
  callbackPrefix: 'sa',
  idPrefix: 'sa',
  decisions: ['accept', 'deny'],
  buttons: [
    { decision: 'accept', text: '✅ Accept' },
    { decision: 'deny', text: '❌ Deny' },
  ],
  logLabel: 'session-action',
  formatText: formatSessionActionApprovalText,
  validatePayload: (payload) => Boolean(payload.tool),
  entryExtras: (payload) => ({ tool: payload.tool }),
  defaultError: 'Failed to resolve action',
  async resolve({ app, session, entry, decision }) {
    const result = await resolveMcpActionApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
    const described = describedActionOutcome(result);
    return {
      answerText: described.answerText,
      showAlert: described.showAlert,
      statusLine: described.statusLine,
      result: {
        action: 'session_action_resolved',
        session_id: entry.sessionId,
        request_id: entry.requestId,
        tool: entry.tool,
        approval_outcome: described.outcome,
      },
    };
  },
  failureResult(entry) {
    return {
      action: 'session_action_resolved',
      session_id: entry.sessionId,
      approval_outcome: 'failed',
    };
  },
});

export const parseSessionActionCallbackData = handler.parseCallbackData;
export const resetTelegramSessionActionApprovalStateForTests = handler.resetForTests;
export const sendSessionActionApprovalToTelegram = handler.send;
export const handleSessionActionCallbackQuery = handler.handle;
