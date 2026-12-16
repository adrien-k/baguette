import { agentDisplayTitle } from '../../utils/sessionAgents.js';

/** Title shown on chat bubbles and the composer placeholder. */
export function chatAgentDisplayName(activeAgent, agentSource) {
  if (activeAgent) return agentDisplayTitle(activeAgent);
  const sdk = agentSource?.agent_sdk;
  if (!sdk) return 'Agent';
  return sdk.charAt(0).toUpperCase() + sdk.slice(1);
}
