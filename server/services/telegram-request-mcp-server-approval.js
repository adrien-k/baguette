/**
 * Interactive Telegram inline-keyboard support for `RequestMcpServer` approvals.
 */
import { truncatePromptText } from './messaging/pending-prompt-store.js';
import { applyRequestMcpServerApproval } from './request-mcp-server-approval.js';
import { createTelegramApprovalHandler } from './telegram-approval-factory.js';

function formatRequestMcpServerApprovalText(data, sessionUrl) {
  const lines = [
    'RequestMcpServer approval requested',
    '',
    `• Server: ${data.name || 'MCP server'}`,
  ];
  if (data.transport) lines.push(`• Transport: ${data.transport}`);
  if (data.url) lines.push(`• URL: ${data.url}`);
  const description = truncatePromptText(data.description, 160);
  if (description) lines.push(`• Description: ${description}`);
  const reason = truncatePromptText(data.reason);
  if (reason) lines.push(`• Reason: ${reason}`);
  if (data.transport === 'sse' || data.pi_note) {
    lines.push('• Note: Pi sessions skip SSE servers; Claude and Cursor still attach them.');
  }
  if (sessionUrl) lines.push('', sessionUrl);
  return lines.join('\n');
}

function describedMcpOutcome(result) {
  if (result.approval_outcome === 'approved') {
    const serverName = result.name ? ` (${result.name})` : '';
    return {
      statusLine: `✓ Approved${serverName} — attaches on the next turn`,
      answerText: 'MCP server approved',
    };
  }
  if (result.approval_outcome === 'rejected') {
    return { statusLine: '✗ Rejected', answerText: 'MCP server rejected' };
  }
  if (result.already) {
    return {
      statusLine: `✓ Already resolved (${result.approval_outcome})`,
      answerText: 'Already resolved',
    };
  }
  return {
    statusLine: `⚠️ ${result.approval_outcome || 'Unknown outcome'}`,
    answerText: 'Resolved',
  };
}

const handler = createTelegramApprovalHandler({
  callbackPrefix: 'rms',
  idPrefix: 'rms',
  decisions: ['approve', 'reject'],
  buttons: [
    { decision: 'approve', text: '✅ Approve' },
    { decision: 'reject', text: '❌ Reject' },
  ],
  logLabel: 'RequestMcpServer',
  formatText: formatRequestMcpServerApprovalText,
  defaultError: 'Failed to attach MCP server',
  async resolve({ app, session, entry, decision }) {
    const result = await applyRequestMcpServerApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
    return {
      ...describedMcpOutcome(result),
      result: {
        action: 'request_mcp_server_resolved',
        session_id: entry.sessionId,
        request_id: entry.requestId,
        approval_outcome: result.approval_outcome,
      },
    };
  },
  failureResult(entry) {
    return {
      action: 'request_mcp_server_resolved',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      approval_outcome: 'failed',
    };
  },
});

export const parseRequestMcpServerCallbackData = handler.parseCallbackData;
export const resetTelegramRequestMcpServerApprovalStateForTests = handler.resetForTests;
export const sendRequestMcpServerApprovalToTelegram = handler.send;
export const handleRequestMcpServerCallbackQuery = handler.handle;
