import { BadRequest } from 'feathers/errors';

import {
  loadBaguetteConfig,
  readBaguetteConfigRaw,
  getAvailableCommands,
  resolveSessionChatRecipes,
  BaguetteConfigError,
} from '../baguette-config.js';

import { isGlobalSession } from '../../../shared/session-scope.js';

export async function commands(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) return { commands: [] };
  const baguetteConfig = await loadBaguetteConfig(session.session_path);
  if (baguetteConfig?.error) throw new BadRequest(baguetteConfig.error);
  try {
    return { commands: getAvailableCommands(baguetteConfig) };
  } catch (err) {
    if (err instanceof BaguetteConfigError) throw new BadRequest(err.message);
    throw err;
  }
}

export async function recipes(service, data, params) {
  const session = params.resolvedSession;
  const agentType = data?.agent_type;
  if (!session?.session_path || isGlobalSession(session)) {
    return resolveSessionChatRecipes(null, { agent_type: agentType });
  }
  const baguetteConfig = await loadBaguetteConfig(session.session_path);
  return resolveSessionChatRecipes(baguetteConfig, { agent_type: agentType });
}

export async function baguetteYaml(service, _data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) {
    return { yaml: null, missing: true };
  }
  const result = await readBaguetteConfigRaw(session.session_path);
  if (result.missing) return { yaml: null, missing: true };
  if (result.error) throw new BadRequest(result.error);
  return { yaml: result.yaml, missing: false };
}
