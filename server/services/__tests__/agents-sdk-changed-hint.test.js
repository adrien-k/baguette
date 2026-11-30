import { describe, it, expect, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { insertTestAgentConfig } from '../../test-utils/agent-configs.js';
import { registerAgentConfigsService } from '../feathers/agent-configs.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerAllSdkPlugins } from '../../agent-sdks/index.js';

const db = createTestDb();

async function makeApp() {
  registerAllSdkPlugins();
  const app = feathers();
  app.set('db', db);
  registerAgentConfigsService(app);
  app.use(
    'sessions',
    {
      get: async (id) => {
        const row = await db('sessions')
          .where({ id: Number(id) })
          .first();
        return row ?? { id: Number(id) };
      },
    },
    { methods: ['get'] }
  );
  const messagesCreated = [];
  app.use(
    'messages',
    {
      create: async (data) => {
        messagesCreated.push(data);
        return { id: messagesCreated.length, ...data };
      },
    },
    { methods: ['create'] }
  );
  app.set('messagesCreated', messagesCreated);
  registerAgentsService(app);
  await app.setup();
  return app;
}

describe('agents patch - sdk_context_wiped_hint', () => {
  let app;
  let user;
  let claudeConfigId;
  let claudeConfig2Id;
  let cursorConfigId;
  let sessionId;
  let agentId;

  const params = () => ({ provider: 'rest', user });

  beforeEach(async () => {
    app = await makeApp();
    await db('session_messages').delete();
    await db('agents').delete();
    await db('sessions').delete();
    await db('agent_configs').delete();
    await db('users').delete();
    await db('users').insert({ github_id: 1, username: 'sdk-switch-user', status: 'approved' });
    user = await db('users').where({ username: 'sdk-switch-user' }).first();
    claudeConfigId = await insertTestAgentConfig(db, user.id, {
      sdk: 'claude',
      label: 'Claude 1',
      apiKey: 'cl-key-1',
    });
    claudeConfig2Id = await insertTestAgentConfig(db, user.id, {
      sdk: 'claude',
      label: 'Claude 2',
      apiKey: 'cl-key-2',
    });
    cursorConfigId = await insertTestAgentConfig(db, user.id, {
      sdk: 'cursor',
      label: 'Cursor 1',
      apiKey: 'cu-key-1',
    });
    [sessionId] = await db('sessions').insert({
      user_id: user.id,
      repo_full_name: 'o/r',
      base_branch: 'main',
      short_id: 'sdk01',
      initial_prompt: 'work',
      status: 'stopped',
    });
    [agentId] = await db('agents').insert({
      session_id: sessionId,
      ref: 1,
      name: 'Builder',
      agent_type: 'builder',
      is_primary: 1,
      status: 'stopped',
      agent_config_id: claudeConfigId,
      agent_sdk: 'claude',
      model: 'sonnet',
      claude_session_id: 'cl-sess-123',
      current_turn_id: 1,
    });
  });

  it('sets sdk_context_wiped_hint=1 and clears stored session ids when SDK changes after prior messages', async () => {
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: agentId,
      type: 'user',
      subtype: 'human',
      message_json: JSON.stringify({ type: 'user', content: 'hi' }),
    });

    const patched = await app
      .service('agents')
      .patch(agentId, { agent_config_id: cursorConfigId }, params());

    expect(patched.agent_sdk).toBe('cursor');
    expect(patched.claude_session_id).toBeNull();
    expect(patched.sdk_context_wiped_hint).toBe(1);
    const created = app.get('messagesCreated');
    expect(created).toHaveLength(1);
    expect(JSON.parse(created[0].message_json)).toMatchObject({
      type: 'system',
      subtype: 'status',
      status: 'Context cleared',
    });
    expect(created[0]).toMatchObject({
      session_id: sessionId,
      agent_id: agentId,
      type: 'system',
      subtype: 'status',
    });
  });

  it('does not set sdk_context_wiped_hint when switching to another config of the same SDK', async () => {
    await db('session_messages').insert({
      session_id: sessionId,
      agent_id: agentId,
      type: 'assistant',
      message_json: JSON.stringify({ type: 'assistant', content: 'hello' }),
    });

    const patched = await app
      .service('agents')
      .patch(agentId, { agent_config_id: claudeConfig2Id }, params());

    expect(patched.agent_sdk).toBe('claude');
    expect(patched.claude_session_id).toBe('cl-sess-123');
    expect(patched.sdk_context_wiped_hint).toBe(0);
    expect(app.get('messagesCreated')).toEqual([]);
  });

  it('does not set sdk_context_wiped_hint when the agent has no prior user or assistant messages', async () => {
    const patched = await app
      .service('agents')
      .patch(agentId, { agent_config_id: cursorConfigId }, params());

    expect(patched.agent_sdk).toBe('cursor');
    expect(patched.claude_session_id).toBeNull();
    expect(patched.sdk_context_wiped_hint).toBe(0);
    expect(app.get('messagesCreated')).toEqual([]);
  });
});
