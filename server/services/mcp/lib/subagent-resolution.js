import { getAgentById, getAgentBySessionRef, SESSION_AGENT_TYPES } from '../../agents-db.js';

const SESSION_AGENT_TYPE_SET = new Set(SESSION_AGENT_TYPES);

/**
 * @param {import('knex').Knex} db
 * @param {number} sessionId
 * @param {{ agent_id?: number, agent_ref?: number }} ids
 */
export async function resolveAgentInSession(db, sessionId, { agent_id, agent_ref }) {
  if (agent_id != null) {
    const id = Number(agent_id);
    if (!Number.isFinite(id)) return null;
    const agent = await getAgentById(db, id);
    if (!agent || agent.session_id !== sessionId) return null;
    if (!SESSION_AGENT_TYPE_SET.has(agent.agent_type)) return null;
    return agent;
  }
  if (agent_ref != null) {
    const ref = Number(agent_ref);
    if (!Number.isFinite(ref)) return null;
    const agent = await getAgentBySessionRef(db, sessionId, ref);
    if (!agent || !SESSION_AGENT_TYPE_SET.has(agent.agent_type)) return null;
    return agent;
  }
  return null;
}
