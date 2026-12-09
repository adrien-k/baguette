import { describe, it, expect, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { insertSessionWithPrimaryBuilder } from '../../test-utils/session-agents.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { insertAgentObserver } from '../agents-db.js';
import { buildUserTurnMessageJson } from '../feathers/message-create-fields.js';
import { USAGE_LIMIT_RESUME_PROMPT } from '../../lib/usage-limit.js';

const db = createTestDb();
const params = (user) => ({ provider: 'rest', user });

let app;
let user;
let sessionId;
let primaryId;

async function sessionWithBuilder(fields) {
  const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
  const configId =
    fields.agent_config_id ?? (await insertTestAgentConfig(db, fields.user_id, { apiKey: 'k' }));
  const id = await insertSessionWithPrimaryBuilder(db, {
    repo_full_name: 'o/r',
    base_branch: 'main',
    local_branch: 'feat',
    initial_prompt: 't',
    session_path: '/tmp/wt',
    model: 'sonnet',
    ...fields,
    agent_config_id: configId,
  });
  return { id, configId };
}

beforeEach(async () => {
  await db('agent_observers').delete();
  await db('agents').delete();
  await db('sessions').delete();
  await db('users').delete();
  await db('repos').delete();
  const [userId] = await db('users').insert({
    github_id: 55,
    username: 'watch-list',
    status: 'approved',
  });
  user = await db('users').where({ id: userId }).first();
  const [repoId] = await db('repos').insert({ full_name: 'o/r', repo_path: '/tmp/r' });
  const created = await sessionWithBuilder({
    user_id: user.id,
    repo_id: repoId,
    short_id: 'wat1',
    label: 'Orchestrator',
    status: 'stopped',
  });
  sessionId = created.id;
  primaryId = (await db('agents').where({ session_id: sessionId, is_primary: 1 }).first()).id;
  app = feathers();
  app.set('db', db);
  registerSessionsService(app);
  registerAgentsService(app);
  await app.setup();
});

describe('agents.listActiveWatches', () => {
  it('returns watched agents ordered with active first and terminal next', async () => {
    const configId = (await db('agents').where({ id: primaryId }).first()).agent_config_id;
    const [reviewerId] = await db('agents').insert({
      session_id: sessionId,
      ref: 2,
      name: 'Reviewer',
      agent_type: 'reviewer',
      is_primary: 0,
      status: 'approval',
      agent_config_id: configId,
      agent_sdk: 'claude',
      model: 'sonnet',
      current_turn_id: 1,
    });
    const other = await sessionWithBuilder({
      user_id: user.id,
      repo_id: (await db('sessions').where({ id: sessionId }).first()).repo_id,
      short_id: 'wat2',
      label: 'Worker',
      status: 'running',
      agent_config_id: configId,
    });
    const workerId = (await db('agents').where({ session_id: other.id, is_primary: 1 }).first()).id;
    const [idleId] = await db('agents').insert({
      session_id: other.id,
      ref: 2,
      name: 'Idle',
      agent_type: 'subagent',
      is_primary: 0,
      status: 'stopped',
      agent_config_id: configId,
      agent_sdk: 'claude',
      model: 'sonnet',
      current_turn_id: 0,
    });
    await insertAgentObserver(db, { agentId: reviewerId, observerAgentId: primaryId });
    await insertAgentObserver(db, { agentId: workerId, observerAgentId: primaryId });
    await insertAgentObserver(db, { agentId: idleId, observerAgentId: primaryId });

    const result = await app
      .service('agents')
      .listActiveWatches({ observer_agent_id: primaryId }, params(user));

    expect(result.observer_agent_id).toBe(primaryId);
    expect(result.watches.map((row) => row.agent_id)).toEqual([reviewerId, workerId, idleId]);
    const worker = result.watches.find((row) => row.agent_id === workerId);
    expect(worker).toMatchObject({
      session_id: other.id,
      session_label: 'Worker',
      status: 'running',
      agent_type: 'builder',
      is_primary: true,
      is_global: false,
    });
    const reviewer = result.watches.find((row) => row.agent_id === reviewerId);
    expect(reviewer).toMatchObject({ status: 'approval', session_id: sessionId });
    const idle = result.watches.find((row) => row.agent_id === idleId);
    expect(idle).toMatchObject({ status: 'stopped', session_id: other.id });
  });

  it('unwatch removes the observer row for the session owner', async () => {
    const configId = (await db('agents').where({ id: primaryId }).first()).agent_config_id;
    const other = await sessionWithBuilder({
      user_id: user.id,
      repo_id: (await db('sessions').where({ id: sessionId }).first()).repo_id,
      short_id: 'wat5',
      label: 'Watched',
      status: 'completed',
      agent_config_id: configId,
    });
    const workerId = (await db('agents').where({ session_id: other.id, is_primary: 1 }).first()).id;
    await insertAgentObserver(db, { agentId: workerId, observerAgentId: primaryId });

    const res = await app
      .service('agents')
      .unwatch({ observer_agent_id: primaryId, agent_id: workerId }, params(user));
    expect(res).toEqual({ ok: true, removed: 1 });

    const remaining = await app
      .service('agents')
      .listActiveWatches({ observer_agent_id: primaryId }, params(user));
    expect(remaining.watches).toEqual([]);
  });

  it('includes stopped watched agents waiting on a scheduled usage-limit resume', async () => {
    const configId = (await db('agents').where({ id: primaryId }).first()).agent_config_id;
    const [waitingSubagentId] = await db('agents').insert({
      session_id: sessionId,
      ref: 2,
      name: 'WaitingHelper',
      agent_type: 'subagent',
      is_primary: 0,
      status: 'stopped',
      agent_config_id: configId,
      agent_sdk: 'claude',
      model: 'sonnet',
      current_turn_id: 1,
    });
    const resumeAt = '2026-12-07T17:00:00.000Z';
    await db('queued_messages').insert({
      session_id: sessionId,
      user_id: user.id,
      agent_id: waitingSubagentId,
      agent_sdk: 'claude',
      model: 'sonnet',
      kind: 'scheduled',
      send_at: resumeAt,
      message_json: buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT),
    });
    await insertAgentObserver(db, { agentId: waitingSubagentId, observerAgentId: primaryId });

    const result = await app
      .service('agents')
      .listActiveWatches({ observer_agent_id: primaryId }, params(user));

    expect(result.watches).toHaveLength(1);
    expect(result.watches[0]).toMatchObject({
      agent_id: waitingSubagentId,
      name: 'WaitingHelper',
      agent_type: 'subagent',
      status: 'stopped',
      usage_limit_resume_at: resumeAt,
      session_id: sessionId,
    });
  });

  it('omits archived sessions and sessions the caller cannot open', async () => {
    const configId = (await db('agents').where({ id: primaryId }).first()).agent_config_id;
    const archived = await sessionWithBuilder({
      user_id: user.id,
      repo_id: (await db('sessions').where({ id: sessionId }).first()).repo_id,
      short_id: 'wat3',
      label: 'Archived',
      status: 'running',
      agent_config_id: configId,
    });
    await db('sessions').where({ id: archived.id }).update({ archived_at: '2020-01-01 00:00:00' });
    const archivedAgentId = (
      await db('agents').where({ session_id: archived.id, is_primary: 1 }).first()
    ).id;

    const [otherUserId] = await db('users').insert({
      github_id: 56,
      username: 'other',
      status: 'approved',
    });
    const secret = await sessionWithBuilder({
      user_id: otherUserId,
      repo_id: (await db('sessions').where({ id: sessionId }).first()).repo_id,
      short_id: 'wat4',
      label: 'Secret',
      status: 'running',
      agent_config_id: configId,
    });
    const secretAgentId = (
      await db('agents').where({ session_id: secret.id, is_primary: 1 }).first()
    ).id;

    await insertAgentObserver(db, { agentId: archivedAgentId, observerAgentId: primaryId });
    await insertAgentObserver(db, { agentId: secretAgentId, observerAgentId: primaryId });

    const result = await app
      .service('agents')
      .listActiveWatches({ observer_agent_id: primaryId }, params(user));
    expect(result.watches).toEqual([]);
  });

  it('rejects a missing id and an observer in a session the caller cannot open', async () => {
    await expect(app.service('agents').listActiveWatches({}, params(user))).rejects.toThrow(
      /observer_agent_id/
    );

    const [otherUserId] = await db('users').insert({
      github_id: 57,
      username: 'stranger',
      status: 'approved',
    });
    const other = await db('users').where({ id: otherUserId }).first();
    await expect(
      app.service('agents').listActiveWatches({ observer_agent_id: primaryId }, params(other))
    ).rejects.toThrow(/no record found/i);
  });
});
