import { createIssueHandlers } from '../lib/issue-handlers.js';
import { createSessionAgentContext } from '../lib/session-agent-context.js';
import { createCurrentSessionInfoTool } from '../lib/current-session-info.js';
import { createCreateIssueTool } from '../tools/create-issue.js';
import { createUpdateIssueTool } from '../tools/update-issue.js';
import { createCloseIssueTool } from '../tools/close-issue.js';
import { buildSessionIssueReadTools } from './base_agent.js';
import { createAccountContext } from '../lib/account-context.js';
import { createListSkillsTool, createReadSkillTool } from '../tools/skills.js';
import { createPrCommentsTool } from '../tools/pr-comments.js';
import { createPrCommentTool } from '../tools/pr-comment.js';
import { createEditPrCommentTool } from '../tools/edit-pr-comment.js';
import { createSessionCostTool } from '../tools/session-cost.js';
import { createSystemStatsTool } from '../tools/system-stats.js';

function loadSessionRow(session, app) {
  return async () => {
    const row = await app.get('db')('sessions').where({ id: session.id }).first();
    return row || session;
  };
}

/** Review-tab agent MCP tools. */
export function buildReviewerAgentTools(session, app, turnAgent = {}) {
  const callerAgent = { agent_type: 'reviewer', ...turnAgent };
  const h = createIssueHandlers(session, app, turnAgent);
  const ctx = createSessionAgentContext(session, app, { callerAgent });
  const account = createAccountContext({ id: session.user_id }, app, { callerSession: session });
  return [
    createListSkillsTool(account),
    createReadSkillTool(account),
    createCurrentSessionInfoTool(loadSessionRow(session, app), {
      readOnlySession: true,
      getRepo: ctx.getRepo,
      getToken: ctx.getToken,
    }),
    createSessionCostTool(ctx),
    createSystemStatsTool(),
    createCreateIssueTool(h),
    ...buildSessionIssueReadTools(session, app),
    createUpdateIssueTool(ctx),
    createCloseIssueTool(ctx),
    createPrCommentsTool(ctx),
    createPrCommentTool(ctx, { forReviewer: true }),
    createEditPrCommentTool(ctx, { forReviewer: true }),
  ];
}

/** @deprecated Use buildReviewerAgentTools */
export function buildReviewerIssueMcpTools(session, app, turnAgent) {
  return buildReviewerAgentTools(session, app, turnAgent);
}
