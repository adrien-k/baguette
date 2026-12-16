import { beforeEach, describe, expect, it, vi } from 'vitest';

const telegram = vi.hoisted(() => ({
  answerCallbackQuery: vi.fn(),
  editMessageReplyMarkup: vi.fn(),
  editMessageText: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock('../telegram.js', () => telegram);

const applyCreateSessionApproval = vi.hoisted(() => vi.fn());
vi.mock('../create-session-approval.js', () => ({ applyCreateSessionApproval }));

const readGitPushApprovalOutcome = vi.hoisted(() => vi.fn());
vi.mock('../git-push-approval-persistence.js', () => ({ readGitPushApprovalOutcome }));

import {
  handleCreateSessionCallbackQuery,
  resetTelegramCreateSessionApprovalStateForTests,
  sendCreateSessionApprovalToTelegram,
} from '../telegram-create-session-approval.js';
import {
  handleGitPushCallbackQuery,
  resetTelegramGitPushApprovalStateForTests,
  sendGitPushApprovalToTelegram,
} from '../telegram-git-push-approval.js';

const session = { id: 10, user_id: 7 };
const owner = { id: 7 };
const integration = { id: 1, token: 'tok' };
const target = { token: 'tok', chatId: '1' };

function appWith({ push, recordGitPushApprovalOutcome } = {}) {
  const db = (table) => {
    if (table !== 'sessions') throw new Error(`unexpected table ${table}`);
    return { where: () => ({ first: async () => session }) };
  };
  return {
    get: () => db,
    service: () => ({
      push,
      recordGitPushApprovalOutcome,
    }),
  };
}

function callbackQuery(id, data) {
  return {
    id,
    data,
    message: { message_id: 5, chat: { id: 1 } },
  };
}

beforeEach(() => {
  resetTelegramCreateSessionApprovalStateForTests();
  resetTelegramGitPushApprovalStateForTests();
  for (const fn of Object.values(telegram)) fn.mockReset().mockResolvedValue({});
  applyCreateSessionApproval.mockReset();
  readGitPushApprovalOutcome.mockReset().mockResolvedValue(null);
});

describe('Telegram CreateSession approval concurrency', () => {
  async function sendPrompt() {
    await sendCreateSessionApprovalToTelegram(target, {
      sessionId: session.id,
      userId: owner.id,
      toolCallRowId: 42,
      data: { request_id: 'req-cs', is_global: true, initial_prompt: 'hi' },
    });
  }

  it('runs the mutation once when two callbacks arrive together', async () => {
    await sendPrompt();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    applyCreateSessionApproval.mockImplementation(async () => {
      await gate;
      return { approval_outcome: 'created', session_id: 99 };
    });

    const app = appWith();
    const first = handleCreateSessionCallbackQuery(
      app,
      integration,
      callbackQuery('cb-1', 'cs:42:approve'),
      owner
    );
    const second = handleCreateSessionCallbackQuery(
      app,
      integration,
      callbackQuery('cb-2', 'cs:42:approve'),
      owner
    );

    const early = await Promise.race([first, second]);
    expect(early).toEqual({ action: 'ignored', reason: 'in_progress' });
    expect(applyCreateSessionApproval).toHaveBeenCalledTimes(1);

    release();
    const results = await Promise.all([first, second]);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'create_session_resolved',
          approval_outcome: 'created',
          created_session_id: 99,
        }),
        { action: 'ignored', reason: 'in_progress' },
      ])
    );
    expect(applyCreateSessionApproval).toHaveBeenCalledTimes(1);
  });

  it('leaves the prompt retryable when approval throws', async () => {
    await sendPrompt();
    applyCreateSessionApproval.mockRejectedValueOnce(new Error('Repository not found'));
    applyCreateSessionApproval.mockResolvedValueOnce({
      approval_outcome: 'created',
      session_id: 3,
    });
    const app = appWith();
    const query = callbackQuery('cb-err', 'cs:42:approve');

    const failed = await handleCreateSessionCallbackQuery(app, integration, query, owner);
    expect(failed).toMatchObject({
      action: 'create_session_resolved',
      approval_outcome: 'failed',
      request_id: 'req-cs',
    });
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith(
      'tok',
      expect.objectContaining({ text: 'Repository not found', showAlert: true })
    );

    const retried = await handleCreateSessionCallbackQuery(app, integration, query, owner);
    expect(retried).toMatchObject({
      action: 'create_session_resolved',
      approval_outcome: 'created',
      created_session_id: 3,
    });
    expect(applyCreateSessionApproval).toHaveBeenCalledTimes(2);
  });

  it('rejects a different user without consuming the prompt', async () => {
    await sendPrompt();
    applyCreateSessionApproval.mockResolvedValue({
      approval_outcome: 'canceled',
      session_id: null,
    });
    const app = appWith();

    const denied = await handleCreateSessionCallbackQuery(
      app,
      integration,
      callbackQuery('cb-deny', 'cs:42:reject'),
      { id: 999 }
    );
    expect(denied).toEqual({ action: 'ignored', reason: 'unauthorized_user' });
    expect(applyCreateSessionApproval).not.toHaveBeenCalled();
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith(
      'tok',
      expect.objectContaining({
        text: 'You are not authorized to resolve this approval.',
        showAlert: true,
      })
    );

    const allowed = await handleCreateSessionCallbackQuery(
      app,
      integration,
      callbackQuery('cb-ok', 'cs:42:reject'),
      owner
    );
    expect(allowed.approval_outcome).toBe('canceled');
    expect(applyCreateSessionApproval).toHaveBeenCalledTimes(1);
  });
});

describe('Telegram GitPush approval concurrency', () => {
  async function sendPrompt() {
    await sendGitPushApprovalToTelegram(target, {
      sessionId: session.id,
      userId: owner.id,
      toolCallRowId: 7,
      data: { request_id: 'req-gp', target_branch: 'main' },
    });
  }

  it('pushes once for a double tap and retries after a transient push error', async () => {
    await sendPrompt();
    const push = vi.fn();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    push.mockImplementationOnce(async () => {
      await gate;
    });
    const app = appWith({ push, recordGitPushApprovalOutcome: vi.fn() });
    const query = () => callbackQuery('cb-gp', 'gp:7:approve');

    const first = handleGitPushCallbackQuery(app, integration, query(), owner);
    const second = handleGitPushCallbackQuery(app, integration, query(), owner);
    const early = await Promise.race([first, second]);
    expect(early).toEqual({ action: 'ignored', reason: 'in_progress' });
    expect(push).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    expect(push).toHaveBeenCalledTimes(1);

    resetTelegramGitPushApprovalStateForTests();
    await sendPrompt();
    push.mockReset();
    push.mockRejectedValueOnce(new Error('remote rejected'));
    push.mockResolvedValueOnce({ ok: true });

    const failed = await handleGitPushCallbackQuery(app, integration, query(), owner);
    expect(failed).toMatchObject({
      action: 'git_push_resolved',
      approval_outcome: 'failed',
      request_id: 'req-gp',
    });
    const retried = await handleGitPushCallbackQuery(app, integration, query(), owner);
    expect(retried).toMatchObject({ approval_outcome: 'pushed', request_id: 'req-gp' });
    expect(push).toHaveBeenCalledTimes(2);
  });
});
