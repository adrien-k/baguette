/**
 * Shared turn-message loading and pending-approval extraction for Slack and Telegram.
 */
import { PUBLIC_HOST } from '../../config.js';
import { baguetteMcpShortName } from '../../../shared/baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from '../../../shared/parse-mcp-json-result.js';
import { questionsFromMcpToolArgs } from '../../../shared/unwrap-mcp-meta-tool.js';
import {
  extractPendingMcpToolApproval,
  extractPendingSessionActionApproval,
} from '../../../shared/telegram-interactive-approvals.js';
import { truncatePromptText } from './pending-prompt-store.js';

export { extractPendingMcpToolApproval, extractPendingSessionActionApproval };

export function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function integrationSessionUrl(integrationId, sessionId) {
  const host = PUBLIC_HOST.replace(/\/+$/, '');
  return `${host}/integrations/${integrationId}/sessions/${sessionId}`;
}

export function isPrimaryBuilder(agentRow) {
  if (!agentRow?.id || !agentRow.session_id || !agentRow.is_primary) return false;
  if (agentRow.agent_type && agentRow.agent_type !== 'builder') return false;
  return true;
}

function isAskUserQuestionsToolName(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (trimmed === 'AskUserQuestions' || trimmed === 'mcp_baguette_AskUserQuestions') return true;
  return baguetteMcpShortName(trimmed) === 'AskUserQuestions';
}

export function extractAskUserQuestionsPayload(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    const parsed = parseJsonObject(row?.message_json);
    if (!parsed) continue;
    const isToolCall = row?.type === 'tool_call' || parsed.type === 'tool_call';
    if (!isToolCall) continue;
    if (parsed.kind !== 'ask_user' && !isAskUserQuestionsToolName(parsed.name)) continue;

    let questions = questionsFromMcpToolArgs(parsed.args ?? {});
    if (questions.length === 0) {
      questions = questionsFromMcpToolArgs(parseMcpJsonResult(parsed.result) ?? {});
    }
    if (questions.length > 0) {
      return { rowId: row?.id ?? null, questions };
    }
  }
  return null;
}

export function loadTurnMessages(db, sessionId, agentId, turnId) {
  let query = db('session_messages').where({ session_id: sessionId, agent_id: agentId });
  if (turnId != null) query = query.where({ turn_id: turnId });
  return query.orderBy('id', 'asc');
}

export function formatCreateSessionApprovalText(data, sessionUrl, heading) {
  const lines = [heading || 'CreateSession approval requested', ''];
  if (data.is_global) {
    lines.push('• Type: Global session');
  } else {
    const repo = data.repo_full_name || 'unknown repo';
    const base = data.base_branch ? ` (base: ${data.base_branch})` : '';
    lines.push(`• Repo: ${repo}${base}`);
  }
  if (data.branch_name) lines.push(`• Branch: ${data.branch_name}`);
  if (data.agent_sdk || data.model) {
    lines.push(`• Model: ${[data.agent_sdk, data.model].filter(Boolean).join(' / ')}`);
  }
  const promptPreview = truncatePromptText(data.initial_prompt);
  if (promptPreview) lines.push(`• Prompt: ${promptPreview}`);
  if (sessionUrl) lines.push('', sessionUrl);
  return lines.join('\n');
}

export function describeCreateSessionOutcome(result) {
  if (result.approval_outcome === 'created') {
    const statusLine =
      result.session_id != null ? `✓ Approved (Session #${result.session_id})` : '✓ Approved';
    return { statusLine, answerText: 'Session approved', showAlert: false };
  }
  if (result.approval_outcome === 'canceled') {
    return { statusLine: '✗ Rejected', answerText: 'Session rejected', showAlert: false };
  }
  return {
    statusLine: `⚠️ Failed: ${result.error_message || 'Unknown error'}`,
    answerText: result.error_message || 'Failed to create session',
    showAlert: true,
  };
}
