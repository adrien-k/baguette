/**
 * Slack interactive payloads (`block_actions`): CreateSession approvals and
 * AskUserQuestions buttons.
 */
import logger from '../../logger.js';
import { handleAskUserBlockAction } from './slack-ask-user.js';
import { handleCreateSessionBlockAction } from './slack-create-session-approval.js';

function firstAction(payload) {
  if (!Array.isArray(payload?.actions) || payload.actions.length === 0) return null;
  return payload.actions[0];
}

/**
 * Dispatches a Slack interactive payload. Returns a result object, or null when
 * the payload is not a `block_actions` click we handle.
 */
export async function handleSlackInteractive(app, slackApp, payload) {
  if (!payload || payload.type !== 'block_actions') return null;
  const action = firstAction(payload);
  if (!action) return { action: 'ignored', reason: 'missing_action' };

  try {
    const askResult = await handleAskUserBlockAction(app, slackApp, payload, action);
    if (askResult) return askResult;
    const createResult = await handleCreateSessionBlockAction(app, slackApp, payload, action);
    if (createResult) return createResult;
  } catch (err) {
    logger.warn(
      { err: err?.message, slackAppId: slackApp?.id },
      'slack: interactive block_actions failed'
    );
    return { action: 'ignored', reason: 'handler_error' };
  }
  return { action: 'ignored', reason: 'unknown_action' };
}
