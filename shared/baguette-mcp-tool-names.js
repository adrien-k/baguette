import { parseMcpJsonResult } from './parse-mcp-json-result.js';

/** PascalCase Baguette MCP tool names (builder + base lists). Used for Cursor kind: mcp. */

export const BAGUETTE_MCP_TOOL_NAMES = new Set([
  'ListSkills',
  'ReadSkill',
  'UpsertSkill',
  'DeleteSkill',
  'ListRepos',
  'ListBranches',
  'ListModels',
  'ListPresetModels',
  'StartSubagent',
  'ListAgents',
  'StartReview',
  'ContinueReview',
  'WatchAgent',
  'StopAgent',
  'CreateSession',
  'SearchSessions',
  'GetSession',
  'ListRunningTasks',
  'CreateAgentMessage',
  'GetAgentMessages',
  'ListLoops',
  'UpsertLoop',
  'DeleteLoop',
  'ListIssues',
  'CreateIssue',
  'UpdateIssue',
  'UpdateIssueStatus',
  'GitPull',
  'GitPush',
  'GitFetch',
  'CurrentSessionInfo',
  'UpdateSession',
  'SessionCost',
  'SystemStats',
  'PrComments',
  'PrMarkCommentViewed',
  'PrComment',
  'EditPrComment',
  'PrReview',
  'PrWorkflows',
  'PrWorkflowLogs',
  'ListGithubPrs',
  'GetGithubPr',
  'AddGithubLabel',
  'PrAction',
  'ListGithubTags',
  'ListProjectCommands',
  'RunTask',
  'AwaitDetachedTask',
  'TaskStatus',
  'KillTask',
  'ReadTaskOutput',
  'ConfigRepoPrompt',
  'SaveMedia',
  'SlackPostMessage',
  'TelegramSendMessage',
  'SetTelegramOutboundSendMode',
  'CreateTodo',
  'UpdateTodo',
  'DeleteTodo',
  'ListTodos',
  'CreatePlan',
  'EditPlan',
  'StartPlan',
  'ListPlans',
  'CompletePlan',
  'ConfigureMcpServer',
  'RequestMcpServer',
]);

export const TURN_ENDING_BAGUETTE_TOOLS = new Set(['AskUserQuestions', 'CreatePlan', 'EditPlan']);

export function baguetteMcpShortName(name) {
  if (!name || typeof name !== 'string') return '';
  return name.replace(/^mcp__baguette__/, '');
}

export function isBaguetteMcpToolName(name) {
  const short = baguetteMcpShortName(name) || name;
  if (short === 'AskUserQuestions') return false;
  return BAGUETTE_MCP_TOOL_NAMES.has(short);
}

export function isTurnEndingBaguetteTool(name) {
  const short = baguetteMcpShortName(name) || name;
  return TURN_ENDING_BAGUETTE_TOOLS.has(short);
}

/** CreatePlan/EditPlan `interactive` flag (default true). When false, persist plan without pausing for user approval. */
export function baguettePlanToolIsInteractive(args) {
  if (!args || typeof args !== 'object') return true;
  const nested = args.arguments;
  const fields = nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : args;
  return fields.interactive !== false;
}

/** Telegram inline-keyboard wiring: see `shared/telegram-interactive-approvals.js`. */
const APPROVAL_GATED_BAGUETTE_TOOLS = new Set([
  'GitPush',
  'CreateSession',
  'CreateSessionMessage',
  'CreateAgentMessage',
  'RequestMcpServer',
]);

function approvalRequestedInResult(result) {
  const parsed = parseMcpJsonResult(result);
  return parsed?.approval_requested === true;
}

/**
 * Whether a successful Baguette MCP tool call should mark the agent awaiting user input.
 * @param {string} name Tool name (short or mcp__baguette__ prefixed)
 * @param {Record<string, unknown> | null | undefined} args
 * @param {unknown} [result] Tool handler return value (needed for approval-gated tools)
 */
export function baguetteToolPausesForUserAfterSuccess(name, args, result) {
  const short = baguetteMcpShortName(name) || name;
  if (
    APPROVAL_GATED_BAGUETTE_TOOLS.has(short) &&
    result != null &&
    approvalRequestedInResult(result)
  ) {
    return true;
  }
  if (!isTurnEndingBaguetteTool(name)) return false;
  if ((short === 'CreatePlan' || short === 'EditPlan') && !baguettePlanToolIsInteractive(args)) {
    return false;
  }
  return true;
}
