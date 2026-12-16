import logger from '../../logger.js';
import { getAgentServiceForSession } from '../agent-session-routing.js';
import { completeSessionMetadata } from '../session-metadata.js';
import { getUtilityModelService } from '../utility-model.js';
import { titleFromPrompt } from '../../../shared/agent-naming.js';

const AGENT_NAME_MAX_LENGTH = 120;

async function labelFromMetadataService(service, opts) {
  const { label } = await completeSessionMetadata(service, opts);
  return label.slice(0, AGENT_NAME_MAX_LENGTH);
}

/**
 * Ask the account utility model for a short agent name. Returns '' when none is
 * configured or the completion is unusable; callers apply their own fallback.
 */
async function completeUtilityAgentName(app, user, prompt) {
  const trimmed = String(prompt ?? '').trim();
  if (!trimmed) return '';
  try {
    const utility = await getUtilityModelService(app, user?.id);
    if (!utility) return '';
    return await labelFromMetadataService(utility.service, {
      taskPrompt: trimmed,
      userId: user?.id ?? null,
      agentConfigId: utility.agent_config_id,
      model: utility.model,
      modelParams: utility.model_params,
    });
  } catch (err) {
    logger.warn({ err: err?.message }, 'Utility model name generation failed');
    return '';
  }
}

/**
 * Ask the session's primary builder model for a short agent name when no utility model
 * is configured. Returns '' when unavailable or unusable.
 */
async function completeSessionBuilderAgentName(app, user, sessionId, primary, prompt) {
  const trimmed = String(prompt ?? '').trim();
  if (!trimmed) return '';
  try {
    const session = await app.get('db')('sessions').where({ id: sessionId }).first();
    if (!session) return '';
    const builderService = await getAgentServiceForSession(app, session);
    return await labelFromMetadataService(builderService, {
      taskPrompt: trimmed,
      userId: user?.id ?? null,
      agentConfigId: primary?.agent_config_id ?? session.agent_config_id ?? null,
      model: primary?.model ?? session.model ?? null,
      modelParams: primary?.model_params ?? session.model_params ?? null,
    });
  } catch (err) {
    logger.warn({ err: err?.message }, 'Session builder name generation failed');
    return '';
  }
}

/**
 * Name a manually started secondary builder when the caller does not pass a name:
 * the user's utility model (Settings → Agent) or, when unset, the session's primary
 * builder summarizes `naming_prompt`, falling back to the prompt's first words, then
 * 'Builder'. The hint is never persisted.
 */
export async function resolveSecondaryBuilderName(context) {
  if (context.method !== 'create') return context;
  const data = context.data ?? {};
  const namingPrompt = typeof data.naming_prompt === 'string' ? data.naming_prompt : '';
  delete data.naming_prompt;
  if (data.agent_type !== 'builder') return context;
  if (typeof data.name === 'string' && data.name.trim()) return context;
  const sessionId = data.session_id;
  if (!sessionId) return context;
  const primary = await context.app
    .get('db')('agents')
    .where({ session_id: sessionId, is_primary: 1 })
    .first();
  if (!primary) return context; // first builder keeps the default naming
  const prompt = namingPrompt.trim();
  let name = prompt ? await completeUtilityAgentName(context.app, context.params.user, prompt) : '';
  if (!name && prompt) {
    name = await completeSessionBuilderAgentName(
      context.app,
      context.params.user,
      sessionId,
      primary,
      prompt
    );
  }
  context.data.name = name || titleFromPrompt(prompt);
  return context;
}
