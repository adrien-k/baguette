/**
 * Slack Block Kit CreateSession / AskUserQuestions buttons.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../../test-utils/db.js';
import {
  insertSlackApp,
  insertGlobalSession,
  insertUser,
  linkSlackUser,
} from '../../__tests__/slack-test-helpers.js';

const slack = vi.hoisted(() => ({
  postBlocks: vi.fn(),
  postEphemeral: vi.fn(),
  updateMessage: vi.fn(),
}));
vi.mock('../slack.js', async (importOriginal) => ({ ...(await importOriginal()), ...slack }));

const applyCreateSessionApproval = vi.hoisted(() => vi.fn());
vi.mock('../../create-session-approval.js', () => ({
  applyCreateSessionApproval,
}));

import {
  handleCreateSessionBlockAction,
  parseCreateSessionActionId,
  resetSlackCreateSessionApprovalStateForTests,
  sendCreateSessionApprovalToSlack,
} from '../slack-create-session-approval.js';
import {
  handleAskUserBlockAction,
  parseAskUserActionId,
  resetSlackAskUserStateForTests,
  sendAskUserQuestionsToSlack,
} from '../slack-ask-user.js';
import { handleSlackInteractive } from '../slack-interactive.js';

const db = createTestDb();

beforeEach(() => {
  resetSlackCreateSessionApprovalStateForTests();
  resetSlackAskUserStateForTests();
  for (const fn of Object.values(slack)) fn.mockReset().mockResolvedValue({ ts: '10.1' });
  applyCreateSessionApproval.mockReset().mockResolvedValue({
    approval_outcome: 'created',
    session_id: 99,
  });
});

describe('action id parsers', () => {
  it('parses CreateSession and AskUserQuestions action ids', () => {
    expect(parseCreateSessionActionId('cs:12:approve')).toEqual({
      promptId: '12',
      decision: 'approve',
    });
    expect(parseCreateSessionActionId('cs:12:reject')).toEqual({
      promptId: '12',
      decision: 'reject',
    });
    expect(parseCreateSessionActionId('nope')).toBeNull();
    expect(parseAskUserActionId('auq:8:0:1')).toEqual({ promptId: '8', qIdx: 0, action: 1 });
    expect(parseAskUserActionId('auq:8:0:done')).toEqual({
      promptId: '8',
      qIdx: 0,
      action: 'done',
    });
    expect(parseAskUserActionId('cs:1:approve')).toBeNull();
  });
});

describe('CreateSession Block Kit', () => {
  it('posts Approve/Reject buttons and resolves an owner click', async () => {
    const ownerId = await insertUser(db);
    const appId = await insertSlackApp(db);
    await linkSlackUser(db, appId, 'UOWNER', ownerId);
    const sessionId = await insertGlobalSession(db, ownerId, appId);
    const slackApp = { id: appId, bot_token: 'xoxb-test' };

    await sendCreateSessionApprovalToSlack(
      { slackApp, channel: 'C1', threadTs: '5.5' },
      {
        sessionId,
        userId: ownerId,
        toolCallRowId: 12,
        data: {
          request_id: 'req-1',
          is_global: false,
          repo_full_name: 'acme/web',
          model: 'haiku',
          initial_prompt: 'fix login',
        },
      }
    );
    expect(slack.postBlocks).toHaveBeenCalledWith(
      'xoxb-test',
      expect.objectContaining({
        channel: 'C1',
        threadTs: '5.5',
        blocks: expect.arrayContaining([expect.objectContaining({ type: 'actions' })]),
      })
    );

    const app = {
      get: () => db,
    };
    const payload = {
      type: 'block_actions',
      user: { id: 'UOWNER' },
      channel: { id: 'C1' },
      message: { ts: '10.1', thread_ts: '5.5' },
      actions: [{ action_id: 'cs:12:approve' }],
    };
    const result = await handleSlackInteractive(app, slackApp, payload);
    expect(result).toMatchObject({
      action: 'create_session_resolved',
      approval_outcome: 'created',
      created_session_id: 99,
    });
    expect(applyCreateSessionApproval).toHaveBeenCalledWith(
      app,
      expect.objectContaining({ id: sessionId }),
      { requestId: 'req-1', decision: 'approve' }
    );
    expect(slack.updateMessage).toHaveBeenCalled();
  });

  it('rejects a click from someone who is not the owner', async () => {
    const ownerId = await insertUser(db);
    const appId = await insertSlackApp(db);
    await linkSlackUser(db, appId, 'UOWNER', ownerId);
    const sessionId = await insertGlobalSession(db, ownerId, appId);
    const slackApp = { id: appId, bot_token: 'xoxb-test' };
    await sendCreateSessionApprovalToSlack(
      { slackApp, channel: 'C1', threadTs: '5.5' },
      {
        sessionId,
        userId: ownerId,
        toolCallRowId: 7,
        data: { request_id: 'req-2', is_global: true, initial_prompt: 'hi' },
      }
    );
    const result = await handleCreateSessionBlockAction(
      { get: () => db },
      slackApp,
      {
        user: { id: 'USTRANGER' },
        channel: { id: 'C1' },
        message: { ts: '10.1' },
      },
      { action_id: 'cs:7:approve' }
    );
    expect(result).toMatchObject({ action: 'ignored', reason: 'unauthorized_user' });
    expect(applyCreateSessionApproval).not.toHaveBeenCalled();
    expect(slack.postEphemeral).toHaveBeenCalled();
  });

  it('updates the card with an error and keeps the entry pending when applyCreateSessionApproval throws', async () => {
    const ownerId = await insertUser(db);
    const appId = await insertSlackApp(db);
    await linkSlackUser(db, appId, 'UOWNER', ownerId);
    const sessionId = await insertGlobalSession(db, ownerId, appId);
    const slackApp = { id: appId, bot_token: 'xoxb-test' };

    await sendCreateSessionApprovalToSlack(
      { slackApp, channel: 'C1', threadTs: '5.5' },
      {
        sessionId,
        userId: ownerId,
        toolCallRowId: 19,
        data: {
          request_id: 'req-fail',
          is_global: false,
          repo_full_name: 'acme/web',
          initial_prompt: 'fix login',
        },
      }
    );

    applyCreateSessionApproval.mockRejectedValueOnce(new Error('Repository not found'));

    const app = { get: () => db };
    const payload = {
      type: 'block_actions',
      user: { id: 'UOWNER' },
      channel: { id: 'C1' },
      message: { ts: '10.1', thread_ts: '5.5' },
      actions: [{ action_id: 'cs:19:approve' }],
    };

    const firstResult = await handleSlackInteractive(app, slackApp, payload);
    expect(firstResult).toEqual({
      action: 'create_session_failed',
      session_id: sessionId,
      request_id: 'req-fail',
      error: 'Repository not found',
    });
    expect(slack.updateMessage).toHaveBeenCalledWith(
      'xoxb-test',
      expect.objectContaining({
        channel: 'C1',
        ts: '10.1',
        text: expect.stringContaining('⚠️ Failed: Repository not found'),
      })
    );

    // Entry was not marked resolved on throw, so a subsequent click is not dropped as expired.
    const retryResult = await handleSlackInteractive(app, slackApp, payload);
    expect(retryResult).toMatchObject({
      action: 'create_session_resolved',
      approval_outcome: 'created',
      created_session_id: 99,
    });
    expect(applyCreateSessionApproval).toHaveBeenCalledTimes(2);
  });
});

describe('AskUserQuestions Block Kit', () => {
  it('posts option buttons and records the owner’s answer', async () => {
    const ownerId = await insertUser(db);
    const appId = await insertSlackApp(db);
    await linkSlackUser(db, appId, 'UOWNER', ownerId);
    const sessionId = await insertGlobalSession(db, ownerId, appId);
    const slackApp = { id: appId, bot_token: 'xoxb-test' };
    const createDefaultBuilderMessage = vi.fn().mockResolvedValue({});
    const app = {
      get: () => db,
      service: (name) => {
        if (name === 'users') return { get: async (id) => db('users').where({ id }).first() };
        if (name === 'sessions') return { createDefaultBuilderMessage };
        throw new Error(name);
      },
    };

    await sendAskUserQuestionsToSlack(
      { slackApp, channel: 'C1', threadTs: '5.5' },
      {
        sessionId,
        agentId: 1,
        userId: ownerId,
        toolCallRowId: 3,
        questions: [
          {
            question: 'Which env?',
            options: [{ label: 'Staging' }, { label: 'Production' }],
          },
        ],
      }
    );
    expect(slack.postBlocks).toHaveBeenCalled();

    const result = await handleAskUserBlockAction(
      app,
      slackApp,
      {
        user: { id: 'UOWNER' },
        channel: { id: 'C1' },
        message: { ts: '10.1', thread_ts: '5.5' },
      },
      { action_id: 'auq:3:0:1' }
    );
    expect(result).toMatchObject({
      action: 'ask_user_answered',
      answers: [{ question: 'Which env?', value: 'Production' }],
    });
    expect(createDefaultBuilderMessage).toHaveBeenCalledWith(
      expect.objectContaining({ subtype: 'ask_user_answer', id: sessionId }),
      expect.any(Object)
    );
  });
});
