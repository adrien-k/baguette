import {
  GLOBAL_SESSION_EXCLUDED_MCP_TOOLS,
  SUBAGENT_EXCLUDED_MCP_TOOLS,
  isGlobalSession,
} from '../../../shared/session-scope.js';
import { buildBaseAgentTools } from './registries/base_agent.js';
import { buildBuilderAgentTools } from './registries/builder_agent.js';
import { wrapBaguetteToolList } from './lib/wrap-baguette-tool-handler.js';
import { applyRepoAccessModeToTools, resolveSessionRepoAccess } from './lib/repo-access-tools.js';
import {
  TELEGRAM_OUTBOUND_SEND_MODE,
  resolveTelegramOutboundSendMode,
} from '../telegram-outbound-send-mode.js';
import { isTelegramConversationSession } from './lib/telegram.js';
import { buildReviewerAgentTools } from './registries/reviewer_agent.js';

export { buildReviewerAgentTools };

/**
 * Creates tool definitions shared between SDK plugins (`adaptTools`).
 * Returns an array of { name, description, schema (Zod shape), handler }.
 *
 * Slack tools are included only when `slackApps` has at least one bot token.
 * Telegram tools are included only when `telegramIntegrations` has at least one enabled integration.
 * Callers (agent services) load configured integrations and pass them in.
 */
export async function buildBaguetteToolList(
  session,
  app,
  { slackApps = [], telegramIntegrations = [], agent = null } = {}
) {
  let baseTools = [];
  let owner = null;
  try {
    owner = await app.service('users').get(session.user_id, {});
    baseTools = buildBaseAgentTools(owner, app, { callerSession: session, callerAgent: agent });
  } catch {
    baseTools = [];
  }

  const telegramOutboundSendMode = await resolveTelegramOutboundSendMode({ app, session });
  const tools = [
    ...baseTools,
    ...buildBuilderAgentTools(session, app, {
      slackApps,
      telegramIntegrations,
      agent,
      telegramOutboundSendMode,
    }),
  ];

  let wrapped = wrapBaguetteToolList(session, app, tools, { agent });
  if (isGlobalSession(session)) {
    const excluded = new Set(GLOBAL_SESSION_EXCLUDED_MCP_TOOLS);
    if (
      isTelegramConversationSession(session, telegramIntegrations) &&
      telegramOutboundSendMode !== TELEGRAM_OUTBOUND_SEND_MODE.MCP
    ) {
      excluded.add('TelegramSendMessage');
    }
    wrapped = wrapped.filter((t) => !excluded.has(t.name));
  }
  if (agent?.agent_type === 'subagent') {
    const excluded = new Set(SUBAGENT_EXCLUDED_MCP_TOOLS);
    wrapped = wrapped.filter((t) => !excluded.has(t.name));
  }
  if (!isGlobalSession(session)) {
    const access = await resolveSessionRepoAccess(session, app, owner);
    wrapped = applyRepoAccessModeToTools(wrapped, access);
  }
  return wrapped;
}

/** Review-tab agent tools: issue workflow plus conditional GitHub PR comment tools. */
export async function buildReviewerToolList(session, app, turnAgent = {}, agent = null) {
  let owner = null;
  try {
    owner = await app.service('users').get(session.user_id, {});
  } catch {
    owner = null;
  }
  const tools = buildReviewerAgentTools(session, app, turnAgent);
  const reviewerAgent = agent ?? { agent_type: 'reviewer', ...turnAgent };
  let wrapped = wrapBaguetteToolList(session, app, tools, { agent: reviewerAgent });
  const access = await resolveSessionRepoAccess(session, app, owner);
  wrapped = applyRepoAccessModeToTools(wrapped, access);
  return wrapped;
}
