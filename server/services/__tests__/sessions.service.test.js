/**
 * Integration tests for the sessions Feathers service.
 *
 * Two describe blocks share the same module-level mocks but use independent
 * in-memory SQLite databases so their setups don't interfere:
 *
 *  1. "custom methods" - stop, commands, remove
 *     All methods now accept integer session id; user scoping is enforced via DB queries.
 *
 *  2. "find, get, create" - standard CRUD with real seeded rows.
 *     Uses a stub messages service so createFirstMessage stays isolated.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { feathers } from 'feathers';
import { BadRequest } from 'feathers/errors';
import {
  createMigratedTestDb,
  createTestDb,
  getPrimaryBuilderAgentId,
  insertTestSession,
  testSessionAgentDefaults,
} from '../../test-utils/db.js';
import {
  generateSessionShortId,
  registerSessionsService,
  resolveSessionFromData,
} from '../feathers/sessions.service.js';
import { patchAgentInternal, registerAgentsService } from '../feathers/agents.service.js';
import { slackFilesDir, slackSessionFilesDir } from '../slack/slack-files.js';
import { insertSlackApp } from './slack-test-helpers.js';
import * as sessionGitStatus from '../session-git-status.js';
import * as sessionPushWorktree from '../session-push-worktree.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { registerReposService } from '../feathers/repos.service.js';
import { registerSessionImagesService } from '../feathers/session-images.service.js';
import { mountAgentConfigs } from '../../test-utils/agent-sdks.js';
import { registerAgentSdk, registerSdkPlugin } from '../../agent-sdks/registry.js';
import {
  BAGUETTE_DESCRIPTION_MARKER,
  BAGUETTE_FOOTER_MARKER,
  createWorktree,
  gitCommitsToPush,
  gitPush,
  gitPull,
  upsertPR,
  getOpenPR,
  getOpenPRByNumber,
  getPRStatus,
  mergePR,
  gitMergeSessionIntoBase,
  markPRDraft,
  markPRReady,
  closePR,
  removeWorktree,
} from '../github.js';

registerSdkPlugin({
  key: 'claude',
  label: 'Claude',
  servicePath: 'claude-agent',
  storedSessionIdColumn: 'claude_session_id',
});
registerSdkPlugin({
  key: 'cursor',
  label: 'Cursor',
  servicePath: 'cursor-agent',
  storedSessionIdColumn: 'cursor_agent_id',
});
registerSdkPlugin({
  key: 'pi',
  label: 'Pi',
  servicePath: 'pi-agent',
  storedSessionIdColumn: 'pi_session_id',
});

// ── Module-level mocks ────────────────────────────────────────────────────────

const {
  stopSession,
  stopTurn,
  syncSessionSettingsFromPatch,
  loadBaguetteConfig,
  readBaguetteConfigRaw,
  completeText,
  buildSystemPromptAppend,
  reviewStop,
  resumeInterruptedReviews,
} = vi.hoisted(() => ({
  stopSession: vi.fn().mockResolvedValue(undefined),
  stopTurn: vi.fn().mockResolvedValue(undefined),
  syncSessionSettingsFromPatch: vi.fn(),
  loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  readBaguetteConfigRaw: vi.fn().mockResolvedValue({ missing: true }),
  completeText: vi.fn().mockResolvedValue('Test task'),
  buildSystemPromptAppend: vi.fn().mockResolvedValue('mocked builder system prompt'),
  reviewStop: vi.fn().mockResolvedValue({ ok: true }),
  resumeInterruptedReviews: vi.fn().mockResolvedValue({ resumed: 0, failed: 0 }),
}));

vi.mock('../review-agent-turn.js', () => ({
  getReviewAgentTurn: () => ({
    stopReviewerAgent: reviewStop,
    resumeInterrupted: resumeInterruptedReviews,
    peekTurnExtras: () => null,
    setTurnExtras: vi.fn(),
  }),
  registerReviewAgentTurn: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd, _args, _opts, cb) => cb(null, { stdout: '', stderr: '' })),
}));

// Push tests below exercise the image-attach resolution path.
vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, GITHUB_ENABLE_IMAGE_ATTACH: true };
});

vi.mock('../../lib/image-asset-upload.js', () => ({
  uploadImageAsset: vi.fn().mockResolvedValue({
    url: 'https://github.com/user-attachments/assets/fresh-url',
  }),
}));

vi.mock('@aws-sdk/client-s3', () => {
  class S3Client {
    constructor() {
      this.send = vi.fn().mockResolvedValue({});
    }
  }
  class PutObjectCommand {
    constructor(input) {
      Object.assign(this, input);
    }
  }
  class DeleteObjectCommand {
    constructor(input) {
      Object.assign(this, input);
    }
  }
  return { S3Client, PutObjectCommand, DeleteObjectCommand };
});

vi.mock('../github.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    createWorktree: vi.fn().mockResolvedValue({ worktreePath: '/tmp/test-worktree' }),
    gitCommitsToPush: vi.fn().mockResolvedValue(0),
    gitPush: vi.fn().mockResolvedValue({ ok: true, branch: 'feature-branch' }),
    gitPull: vi.fn().mockResolvedValue({ ok: true }),
    upsertPR: vi.fn().mockResolvedValue({ url: 'https://github.com/o/r/pull/1', number: 1 }),
    getOpenPRByNumber: vi.fn(),
    getOpenPR: vi.fn().mockResolvedValue(null),
    getPRStatus: vi.fn().mockResolvedValue('open'),
    mergePR: vi.fn().mockResolvedValue(undefined),
    gitMergeSessionIntoBase: vi.fn().mockResolvedValue({ ok: true }),
    markPRReady: vi.fn().mockResolvedValue(undefined),
    markPRDraft: vi.fn().mockResolvedValue(undefined),
    closePR: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig,
    readBaguetteConfigRaw,
  };
});

vi.mock('../session-prompt.js', () => ({
  buildSystemPromptAppend,
}));

// ── Shared helpers ────────────────────────────────────────────────────────────

const params = (user) => ({ provider: 'rest', user });

const claudeHandleMessageCreated = vi.fn().mockResolvedValue(undefined);
const cursorHandleMessageCreated = vi.fn().mockResolvedValue(undefined);
const deleteSessionTasks = vi.fn().mockResolvedValue(undefined);
const usersServiceGet = vi.fn().mockResolvedValue({ id: 1, access_token: 'test-token' });
// Not Feathers methods (like the real service): called directly by sessions.service.
const findRunningTask = vi.fn().mockReturnValue(null);
const tasksCreate = vi.fn(async (data) => ({ id: 42, ...data }));
const getTask = vi.fn().mockReturnValue(null);

function claudeInterruptedResumable(_session, { agent } = {}) {
  return Boolean(agent?.claude_session_id);
}

function cursorInterruptedResumable(_session, { agent } = {}) {
  return Boolean(agent?.cursor_agent_id);
}

function makeApp(db) {
  const app = feathers();
  app.set('db', db);
  app.use(
    'tasks',
    {
      deleteSessionTasks,
      create: tasksCreate,
      find: async (params) => {
        const sessionId = params.query?.session_id != null ? Number(params.query.session_id) : null;
        const status = params.query?.status;
        return [].filter((t) => {
          if (sessionId != null && t.session_id !== sessionId) return false;
          if (status != null && t.status !== status) return false;
          return true;
        });
      },
      _findRunningTask: findRunningTask,
      getTask,
    },
    { methods: ['deleteSessionTasks', 'create', 'find'] }
  );
  mountAgentConfigs(app);
  app.use(
    'claude-agent',
    {
      stopSession,
      stopTurn,
      handleMessageCreated: claudeHandleMessageCreated,
      syncSessionSettingsFromPatch,
      completeText,
      isInterruptedSessionResumable: claudeInterruptedResumable,
    },
    {
      methods: [
        'stopSession',
        'stopTurn',
        'handleMessageCreated',
        'syncSessionSettingsFromPatch',
        'completeText',
        'isInterruptedSessionResumable',
      ],
    }
  );
  app.use(
    'cursor-agent',
    {
      stopSession,
      completeText,
      handleMessageCreated: cursorHandleMessageCreated,
      isInterruptedSessionResumable: cursorInterruptedResumable,
    },
    {
      methods: [
        'stopSession',
        'completeText',
        'handleMessageCreated',
        'isInterruptedSessionResumable',
      ],
    }
  );
  registerAgentSdk(app, { key: 'claude', label: 'Claude', servicePath: 'claude-agent' });
  registerAgentSdk(app, { key: 'cursor', label: 'Cursor', servicePath: 'cursor-agent' });
  app.use('users', { get: usersServiceGet }, { methods: ['get'] });
  registerSessionsService(app);
  registerAgentsService(app);
  registerMessagesService(app);
  registerQueuedMessagesService(app);
  registerSessionImagesService(app);
  return app;
}

async function seedUserAndSession(db, { github_id, username, shortId, sessionPath = null } = {}) {
  await db('users').insert({ github_id, username, status: 'approved' });
  const user = await db('users').where({ username }).first();

  await db('repos')
    .insert({ full_name: 'test/repo', repo_path: '/tmp/repo' })
    .onConflict('full_name')
    .ignore();
  const repo = await db('repos').where({ full_name: 'test/repo' }).first();

  const sessId = await insertTestSession(db, {
    user_id: user.id,
    repo_id: repo.id,
    repo_full_name: 'test/repo',
    base_branch: 'main',
    initial_prompt: `Task for ${username}`,
    short_id: shortId,
    status: 'active',
    session_path: sessionPath,
    ...testSessionAgentDefaults,
  });

  return { user, repo, sessId };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Custom methods: stop, commands, remove
// ─────────────────────────────────────────────────────────────────────────────

describe('Sessions service - custom methods', () => {
  const db = createTestDb();

  let app;
  let userId;
  let otherUserId;
  let sessId;

  beforeEach(async () => {
    vi.clearAllMocks();
    stopSession.mockResolvedValue(undefined);
    loadBaguetteConfig.mockResolvedValue(null);

    const result = await seedUserAndSession(db, {
      github_id: 1001,
      username: 'alice',
      shortId: 'abc123',
      sessionPath: '/tmp/wt',
    });
    userId = result.user.id;
    sessId = result.sessId;

    await db('users').insert({
      github_id: 1002,
      username: 'bob',
      status: 'approved',
    });
    otherUserId = (await db('users').where({ username: 'bob' }).first()).id;

    app = makeApp(db);
    await app.setup();
  });

  // ── stop ───────────────────────────────────────────────────────────────────

  describe('stop', () => {
    it('stops session, updates status to stopped, returns { ok: true }', async () => {
      const builder = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      await db('agents').where({ id: builder.id }).update({ status: 'running', active_turn_id: 3 });

      const result = await app.service('sessions').stop(sessId, params({ id: userId }));

      expect(stopSession).toHaveBeenCalledWith(sessId, expect.anything());
      expect(result).toEqual({ ok: true });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.status).toBe('stopped');
      const agentAfter = await db('agents').where({ id: builder.id }).first();
      expect(agentAfter.status).toBe('stopped');
      expect(agentAfter.active_turn_id).toBeNull();
    });

    it('session stop also stops extra builders', async () => {
      const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      await db('agents').where({ id: primary.id }).update({ status: 'running', active_turn_id: 1 });
      const [extraId] = await db('agents').insert({
        session_id: sessId,
        ref: 2,
        name: 'Extra',
        agent_type: 'builder',
        is_primary: 0,
        status: 'running',
        agent_sdk: primary.agent_sdk,
        model: primary.model,
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
        current_turn_id: 1,
        active_turn_id: 1,
      });

      await app.service('sessions').stop(sessId, params({ id: userId }));

      const extraAfter = await db('agents').where({ id: extraId }).first();
      expect(extraAfter.status).toBe('stopped');
      expect(extraAfter.active_turn_id).toBeNull();
    });

    it('cancels in-flight provisioning on stop and ends stopped', async () => {
      await db('sessions')
        .where({ id: sessId })
        .update({ status: 'provisioning', session_path: null });
      const sessionsSvc = app.service('sessions');
      // A pending provisioning job whose promise has not settled yet.
      let settleJob;
      const job = new Promise((resolve) => {
        settleJob = resolve;
      });
      sessionsSvc._trackProvisioning(sessId, job);
      sessionsSvc._provisioningAbortSessionIds.add(sessId);

      const result = await app.service('sessions').stop(sessId, params({ id: userId }));

      expect(result).toEqual({ ok: true });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.status).toBe('stopped');
      // The abort registration stays until the provisioning job settles, so a late
      // setup error or finalize cannot resurrect or fail the stopped session.
      expect(sessionsSvc._provisioningAbortSessionIds.has(sessId)).toBe(true);

      settleJob();
      await job;
      await new Promise((resolve) => setImmediate(resolve));
      expect(sessionsSvc._provisioningAbortSessionIds.has(sessId)).toBe(false);
    });

    it('stop of a non-provisioning session does not register a provisioning abort', async () => {
      await app.service('sessions').stop(sessId, params({ id: userId }));
      expect(app.service('sessions')._provisioningAbortSessionIds.has(sessId)).toBe(false);
    });

    it('rejects with NotFound for an unknown id', async () => {
      await expect(
        app.service('sessions').stop(99999, params({ id: userId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects with NotFound when session belongs to another user', async () => {
      await expect(
        app.service('sessions').stop(sessId, params({ id: otherUserId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects when not authenticated', async () => {
      await expect(app.service('sessions').stop(sessId, { provider: 'rest' })).rejects.toThrow(
        'Not authenticated'
      );
    });
  });

  describe('agents.stop', () => {
    it('stops the primary builder without stopping extra builders', async () => {
      const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      await db('agents').where({ id: primary.id }).update({ status: 'running', active_turn_id: 1 });
      const [extraId] = await db('agents').insert({
        session_id: sessId,
        ref: 2,
        name: 'Extra',
        agent_type: 'builder',
        is_primary: 0,
        status: 'running',
        agent_sdk: primary.agent_sdk,
        model: primary.model,
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
        current_turn_id: 1,
        active_turn_id: 1,
      });

      const result = await app
        .service('agents')
        .stop({ agent_id: primary.id }, params({ id: userId }));

      expect(result).toEqual({ ok: true, agent_id: primary.id });
      expect(stopTurn).toHaveBeenCalledWith(sessId, expect.anything());
      const primaryAfter = await db('agents').where({ id: primary.id }).first();
      expect(primaryAfter.status).toBe('stopped');
      expect(primaryAfter.active_turn_id).toBeNull();
      const extraAfter = await db('agents').where({ id: extraId }).first();
      expect(extraAfter.status).toBe('running');
      expect(extraAfter.active_turn_id).toBe(1);
      const sessionAfter = await db('sessions').where({ id: sessId }).first();
      expect(sessionAfter.status).toBe('active');
    });

    it('stops active subagents spawned by the stopped parent agent', async () => {
      const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      await db('agents').where({ id: primary.id }).update({ status: 'running', active_turn_id: 1 });
      const [subId] = await db('agents').insert({
        session_id: sessId,
        ref: 2,
        name: 'Child subagent',
        agent_type: 'subagent',
        is_primary: 0,
        status: 'running',
        parent_agent_id: primary.id,
        agent_sdk: primary.agent_sdk,
        model: primary.model,
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
        current_turn_id: 1,
        active_turn_id: 1,
      });

      const result = await app
        .service('agents')
        .stop({ agent_id: primary.id }, params({ id: userId }));

      expect(result).toEqual({ ok: true, agent_id: primary.id });
      expect(stopTurn).toHaveBeenCalledWith(subId, expect.anything());
      expect(stopTurn).toHaveBeenCalledWith(sessId, expect.anything());
      const subAfter = await db('agents').where({ id: subId }).first();
      expect(subAfter.status).toBe('stopped');
      expect(subAfter.active_turn_id).toBeNull();
      const primaryAfter = await db('agents').where({ id: primary.id }).first();
      expect(primaryAfter.status).toBe('stopped');
    });
  });

  // ── createDefaultBuilderMessage ────────────────────────────────────────────

  describe('createDefaultBuilderMessage', () => {
    it('creates a user message with primary builder identity', async () => {
      const builder = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      await db('agents').where({ id: builder.id }).update({ model: 'test-model' });

      const result = await app
        .service('sessions')
        .createDefaultBuilderMessage(
          { id: sessId, content: 'Proceed with the plan.' },
          params({ id: userId })
        );

      expect(result.type).toBe('user');
      expect(result.agent_id).toBe(builder.id);
      expect(result.model).toBe('test-model');
      const parsed = JSON.parse(result.message_json);
      const text = parsed.content ?? parsed.message?.content;
      expect(text).toBe('Proceed with the plan.');
    });

    it('rejects empty content', async () => {
      await expect(
        app
          .service('sessions')
          .createDefaultBuilderMessage({ id: sessId, content: '   ' }, params({ id: userId }))
      ).rejects.toBeBadRequestError();
    });

    it('creates ask_user_answer with structured answers', async () => {
      const builder = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      const answers = [{ question: 'Pick one', value: 'A' }];

      const result = await app.service('sessions').createDefaultBuilderMessage(
        {
          id: sessId,
          content: '**Pick one**: A',
          subtype: 'ask_user_answer',
          answers,
        },
        params({ id: userId })
      );

      expect(result.type).toBe('user');
      expect(result.subtype).toBe('ask_user_answer');
      expect(result.agent_id).toBe(builder.id);
      const parsed = JSON.parse(result.message_json);
      expect(parsed.subtype).toBe('ask_user_answer');
      expect(parsed.content).toBe('**Pick one**: A');
      expect(parsed.answers).toEqual(answers);
    });

    it('creates plan_proceed for Run the plan', async () => {
      const result = await app.service('sessions').createDefaultBuilderMessage(
        {
          id: sessId,
          content: 'Proceed with plan #2.',
          subtype: 'plan_proceed',
        },
        params({ id: userId })
      );

      expect(result.subtype).toBe('plan_proceed');
      const parsed = JSON.parse(result.message_json);
      expect(parsed.subtype).toBe('plan_proceed');
      expect(parsed.content).toBe('Proceed with plan #2.');
    });

    it('rejects malformed ask_user_answer rows', async () => {
      await expect(
        app.service('sessions').createDefaultBuilderMessage(
          {
            id: sessId,
            content: '**Q**: A',
            subtype: 'ask_user_answer',
            answers: [{}],
          },
          params({ id: userId })
        )
      ).rejects.toThrow();
    });

    it('targets the given session agent instead of the primary builder', async () => {
      const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
      const [extraBuilderId] = await db('agents').insert({
        session_id: sessId,
        ref: 2,
        name: 'Extra',
        agent_type: 'builder',
        is_primary: 0,
        status: 'stopped',
        agent_sdk: primary.agent_sdk,
        model: 'extra-model',
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
        current_turn_id: 0,
      });
      const answers = [{ question: 'Pick one', value: 'A' }];

      const result = await app.service('sessions').createDefaultBuilderMessage(
        {
          id: sessId,
          content: '**Pick one**: A',
          subtype: 'ask_user_answer',
          answers,
          agent_id: extraBuilderId,
        },
        params({ id: userId })
      );

      expect(result.agent_id).toBe(extraBuilderId);
      expect(result.model).toBe('extra-model');
      expect(result.agent_id).not.toBe(primary.id);
    });

    it('rejects agent_id that is not in the session', async () => {
      await expect(
        app.service('sessions').createDefaultBuilderMessage(
          {
            id: sessId,
            content: '**Pick one**: A',
            subtype: 'ask_user_answer',
            answers: [{ question: 'Pick one', value: 'A' }],
            agent_id: 99999,
          },
          params({ id: userId })
        )
      ).rejects.toBeBadRequestError();
    });

    it('rejects agent_id belonging to another session', async () => {
      const other = await seedUserAndSession(db, {
        github_id: 1099,
        username: 'carol',
        shortId: 'carol1',
      });
      const otherBuilder = await db('agents')
        .where({ session_id: other.sessId, is_primary: 1 })
        .first();

      await expect(
        app
          .service('sessions')
          .createDefaultBuilderMessage(
            { id: sessId, content: 'Proceed with the plan.', agent_id: otherBuilder.id },
            params({ id: userId })
          )
      ).rejects.toBeBadRequestError();
    });
  });

  // ── merge ──────────────────────────────────────────────────────────────────

  describe('merge', () => {
    beforeEach(async () => {
      const session = await db('sessions').where({ id: sessId }).first();
      await db('repos')
        .where({ id: session.repo_id })
        .update({ origin: 'https://github.com/test/repo.git', access_mode: 'github' });
      await db('sessions')
        .where({ id: sessId })
        .update({ pr_number: 42, pr_status: 'open', repo_full_name: 'test/repo' });
      mergePR.mockResolvedValue(undefined);
      gitMergeSessionIntoBase.mockClear();
    });

    it('merges PR, updates pr_status, and archives when archive is true', async () => {
      const result = await app
        .service('sessions')
        .merge({ id: sessId, archive: true }, params({ id: userId }));

      expect(mergePR).toHaveBeenCalledWith('test-token', 'test/repo', 42);
      expect(result).toEqual({ ok: true, merged: true, archived: true });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('merged');
      await vi.waitFor(async () => {
        const archived = await db('sessions').where({ id: sessId }).first();
        expect(archived.archived_at).not.toBeNull();
      });
    });

    it('returns merge success when archive is requested even if archive fails', async () => {
      const sessionsSvc = app.service('sessions');
      vi.spyOn(sessionsSvc, 'archive').mockRejectedValueOnce(
        new BadRequest('Session is archiving')
      );

      const result = await sessionsSvc.merge({ id: sessId, archive: true }, params({ id: userId }));
      expect(result).toEqual({ ok: true, merged: true, archived: true });

      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('merged');
    });

    it('merges a local repository via gitMergeSessionIntoBase', async () => {
      const session = await db('sessions').where({ id: sessId }).first();
      await db('repos')
        .where({ id: session.repo_id })
        .update({ origin: null, access_mode: 'local' });
      await db('sessions').where({ id: sessId }).update({
        pr_number: null,
        pr_status: null,
        session_path: 'repos/test/sessions/x/worktree',
        local_branch: 'feat-local',
        remote_branch: 'feat',
        base_branch: 'main',
      });

      const result = await app.service('sessions').merge({ id: sessId }, params({ id: userId }));

      expect(gitMergeSessionIntoBase).toHaveBeenCalled();
      expect(mergePR).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, merged: true, archived: false, local: true });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('merged');
    });
  });

  // ── pull ───────────────────────────────────────────────────────────────────

  describe('pull', () => {
    beforeEach(async () => {
      const session = await db('sessions').where({ id: sessId }).first();
      await db('repos')
        .where({ id: session.repo_id })
        .update({ origin: 'https://github.com/test/repo.git', access_mode: 'github' });
      await db('sessions')
        .where({ id: sessId })
        .update({ remote_branch: 'feature-branch', session_path: '/tmp/wt' });
      gitPull.mockResolvedValue({ ok: true });
    });

    it('pulls the remote branch into the worktree', async () => {
      const result = await app.service('sessions').pull({ id: sessId }, params({ id: userId }));

      expect(gitPull).toHaveBeenCalled();
      expect(result).toEqual({ ok: true });
    });

    it('rejects when session has no remote branch', async () => {
      await db('sessions').where({ id: sessId }).update({ remote_branch: null });
      await expect(
        app.service('sessions').pull({ id: sessId }, params({ id: userId }))
      ).rejects.toBeBadRequestError();
      expect(gitPull).not.toHaveBeenCalled();
    });

    it('returns skip message when remote branch is missing on origin', async () => {
      gitPull.mockResolvedValueOnce({
        ok: true,
        message: 'Remote branch not found, skipping pull',
      });
      const result = await app.service('sessions').pull({ id: sessId }, params({ id: userId }));
      expect(result.message).toContain('skipping pull');
    });
  });

  // ── setPrDraft ─────────────────────────────────────────────────────────────

  describe('setPrDraft', () => {
    beforeEach(async () => {
      await db('sessions')
        .where({ id: sessId })
        .update({ pr_number: 42, pr_status: 'open', repo_full_name: 'test/repo' });
      markPRReady.mockClear();
      markPRDraft.mockClear();
    });

    it('marks an open PR as draft', async () => {
      const result = await app
        .service('sessions')
        .setPrDraft({ id: sessId, draft: true }, params({ id: userId }));

      expect(markPRDraft).toHaveBeenCalledWith('test-token', 'test/repo', 42);
      expect(markPRReady).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, pr_status: 'draft' });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('draft');
    });

    it('marks a draft PR ready for review', async () => {
      await db('sessions').where({ id: sessId }).update({ pr_status: 'draft' });

      const result = await app
        .service('sessions')
        .setPrDraft({ id: sessId, draft: false }, params({ id: userId }));

      expect(markPRReady).toHaveBeenCalledWith('test-token', 'test/repo', 42);
      expect(markPRDraft).not.toHaveBeenCalled();
      expect(result).toEqual({ ok: true, pr_status: 'open' });
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('open');
    });
  });

  // ── commands ───────────────────────────────────────────────────────────────

  describe('commands', () => {
    it('returns empty commands when host config is null', async () => {
      const result = await app.service('sessions').commands(sessId, params({ id: userId }));

      expect(loadBaguetteConfig).toHaveBeenCalledWith('/tmp/wt');
      expect(result).toEqual({ commands: [] });
    });

    it('returns commands from host config', async () => {
      loadBaguetteConfig.mockResolvedValue({
        session: {
          commands: [
            { label: 'Run tests', run: 'npm test' },
            { label: 'Lint', run: 'npm run lint' },
          ],
        },
      });

      const result = await app.service('sessions').commands(sessId, params({ id: userId }));

      expect(result).toEqual({
        commands: [
          { label: 'Run tests', run: 'npm test' },
          { label: 'Lint', run: 'npm run lint' },
        ],
      });
    });

    it('returns empty commands when session has no session_path', async () => {
      const sessId2 = await insertTestSession(db, {
        user_id: userId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'no wt',
        short_id: 'nowt11',
        status: 'active',
        session_path: null,
      });

      const result = await app.service('sessions').commands(sessId2, params({ id: userId }));

      expect(loadBaguetteConfig).not.toHaveBeenCalled();
      expect(result).toEqual({ commands: [] });
    });

    it('rejects with NotFound for an unknown id', async () => {
      await expect(
        app.service('sessions').commands(99999, params({ id: userId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects with NotFound when session belongs to another user', async () => {
      await expect(
        app.service('sessions').commands(sessId, params({ id: otherUserId }))
      ).rejects.toBeNotFoundError();
    });
  });

  describe('recipes', () => {
    it('returns built-in recipes when host config is null', async () => {
      const result = await app.service('sessions').recipes(sessId, params({ id: userId }));

      expect(result.recipes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'git_sync', label: 'Git sync', builtin: true }),
          expect.objectContaining({ id: 'check_ci', label: 'Check CI', builtin: true }),
          expect.objectContaining({ id: 'check_comments', label: 'Check comments', builtin: true }),
        ])
      );
      expect(result.recipes.filter((r) => !r.builtin)).toEqual([]);
    });

    it('appends custom recipes from host config', async () => {
      loadBaguetteConfig.mockResolvedValue({
        recipes: [
          {
            label: 'Dependency audit',
            description: 'Scan packages',
            prompt: 'Run npm audit and fix issues.',
          },
        ],
      });

      const result = await app.service('sessions').recipes(sessId, params({ id: userId }));

      const custom = result.recipes.filter((r) => !r.builtin);
      expect(custom).toEqual([
        {
          id: 'custom:dependency-audit',
          label: 'Dependency audit',
          description: 'Scan packages',
          prompt: 'Run npm audit and fix issues.',
          builtin: false,
        },
      ]);
    });

    it('returns built-in recipes when custom recipes config is invalid', async () => {
      loadBaguetteConfig.mockResolvedValue({ recipes: { bad: true } });

      const result = await app.service('sessions').recipes(sessId, params({ id: userId }));

      expect(result.config_error).toMatch(/recipes must be an array/);
      expect(result.recipes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'git_sync', builtin: true }),
          expect.objectContaining({ id: 'check_ci', builtin: true }),
          expect.objectContaining({ id: 'check_comments', builtin: true }),
        ])
      );
      expect(result.recipes.some((r) => !r.builtin)).toBe(false);
    });

    it('returns built-in recipes when host config failed to load', async () => {
      loadBaguetteConfig.mockResolvedValue({ error: 'Invalid .baguette.yaml' });

      const result = await app.service('sessions').recipes(sessId, params({ id: userId }));

      expect(result.config_error).toBe('Invalid .baguette.yaml');
      expect(result.recipes.map((r) => r.id)).toEqual(
        expect.arrayContaining(['git_sync', 'check_ci', 'check_comments'])
      );
    });

    it('uses reviewer Check comments prompt when agent_type is reviewer', async () => {
      const { getBuiltinChatRecipes } = await import('../../../shared/session-chat-recipes.js');

      const result = await app
        .service('sessions')
        .recipes({ id: sessId, agent_type: 'reviewer' }, params({ id: userId }));

      const checkComments = result.recipes.find((r) => r.id === 'check_comments');
      const expected = getBuiltinChatRecipes({ agent_type: 'reviewer' }).find(
        (r) => r.id === 'check_comments'
      );
      expect(checkComments?.prompt).toBe(expected?.prompt);
    });
  });

  describe('baguetteYaml', () => {
    it('returns missing when config file is absent', async () => {
      readBaguetteConfigRaw.mockResolvedValue({ missing: true });

      const result = await app.service('sessions').baguetteYaml(sessId, params({ id: userId }));

      expect(readBaguetteConfigRaw).toHaveBeenCalledWith('/tmp/wt');
      expect(result).toEqual({ yaml: null, missing: true });
    });

    it('returns raw yaml from worktree', async () => {
      readBaguetteConfigRaw.mockResolvedValue({ yaml: 'session:\n  init: npm ci\n' });

      const result = await app.service('sessions').baguetteYaml(sessId, params({ id: userId }));

      expect(result).toEqual({ yaml: 'session:\n  init: npm ci\n', missing: false });
    });

    it('returns missing when session has no session_path', async () => {
      const sessId2 = await insertTestSession(db, {
        user_id: userId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'no wt',
        short_id: 'nowt12',
        status: 'active',
        session_path: null,
      });

      const result = await app.service('sessions').baguetteYaml(sessId2, params({ id: userId }));

      expect(readBaguetteConfigRaw).not.toHaveBeenCalled();
      expect(result).toEqual({ yaml: null, missing: true });
    });
  });

  // ── startPreviewService ────────────────────────────────────────────────────

  describe('startPreviewService', () => {
    beforeEach(() => {
      loadBaguetteConfig.mockResolvedValue({
        services: { app: { task: 'dev', expose: 'PORT' } },
        session: { tasks: { dev: { run: 'npm start', ports: ['PORT'] } } },
      });
      findRunningTask.mockReturnValue(null);
      tasksCreate.mockClear();
    });

    it('starts the sole preview service when service name is omitted', async () => {
      const result = await app
        .service('sessions')
        .startPreviewService({ id: sessId }, params({ id: userId }));

      expect(tasksCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: sessId,
          task_key: 'dev',
        }),
        expect.anything()
      );
      expect(result.id).toBe(42);
    });

    it('does not set ttl_ms (preview tab is a manual start, not proxy idle shutdown)', async () => {
      await app.service('sessions').startPreviewService({ id: sessId }, params({ id: userId }));

      const [createData] = tasksCreate.mock.calls[0];
      expect(createData).not.toHaveProperty('ttl_ms');
    });

    it('clears then starts: stops the task already running for the service', async () => {
      const kill = vi.fn().mockResolvedValue(true);
      findRunningTask.mockReturnValue({ id: 7, ports: { PORT: 3000 }, kill });

      await app.service('sessions').startPreviewService({ id: sessId }, params({ id: userId }));

      expect(kill).toHaveBeenCalled();
      expect(tasksCreate).toHaveBeenCalledTimes(1);
    });

    it('rejects when the service is not configured', async () => {
      loadBaguetteConfig.mockResolvedValue({});

      await expect(
        app.service('sessions').startPreviewService({ id: sessId }, params({ id: userId }))
      ).rejects.toThrow('No preview services are configured for this session');
    });

    it('rejects with NotFound when session belongs to another user', async () => {
      await expect(
        app.service('sessions').startPreviewService({ id: sessId }, params({ id: otherUserId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects with NotFound when a collaborator starts preview on a shared session', async () => {
      await db('sessions').where({ id: sessId }).update({ is_shared: 1 });
      await expect(
        app.service('sessions').startPreviewService({ id: sessId }, params({ id: otherUserId }))
      ).rejects.toBeNotFoundError();
      expect(tasksCreate).not.toHaveBeenCalled();
    });
  });

  // ── remove ─────────────────────────────────────────────────────────────────

  describe('archive', () => {
    it('closes a draft PR on GitHub when close_pr is set', async () => {
      await db('sessions').where({ id: sessId }).update({
        pr_number: 42,
        pr_status: 'draft',
        pr_url: 'https://github.com/test/repo/pull/42',
      });
      closePR.mockClear();

      await app.service('sessions').archive(sessId, {
        ...params({ id: userId }),
        query: { close_pr: true },
      });

      expect(closePR).toHaveBeenCalledWith('test-token', 'test/repo', 42);
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.pr_status).toBe('closed');
      expect(row.archived_at).toBeTruthy();
    });

    it('rejects close_pr when the session PR is not a draft', async () => {
      await db('sessions').where({ id: sessId }).update({
        pr_number: 42,
        pr_status: 'open',
        pr_url: 'https://github.com/test/repo/pull/42',
      });

      await expect(
        app.service('sessions').archive(sessId, {
          ...params({ id: userId }),
          query: { close_pr: true },
        })
      ).rejects.toThrow(/draft pull requests/);

      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.archived_at).toBeFalsy();
      expect(closePR).not.toHaveBeenCalled();
    });

    describe('Slack files', () => {
      const exists = (dir) =>
        fs.promises.access(dir).then(
          () => true,
          () => false
        );

      const makeFile = async (dir) => {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(path.join(dir, 'a.png'), 'x');
      };

      it('deletes the files downloaded for the session', async () => {
        await makeFile(slackSessionFilesDir(sessId));

        await app.service('sessions').archive(sessId, params({ id: userId }));

        expect(await exists(slackSessionFilesDir(sessId))).toBe(false);
      });

      it("deletes a global session's saved attachments too", async () => {
        const slackAppId = await insertSlackApp(db);
        await db('sessions').where({ id: sessId }).update({ integration_id: slackAppId });
        await db('integration_threads').insert({
          integration_id: slackAppId,
          session_id: sessId,
          external_chat_id: 'C1',
          external_thread_id: '111.222',
        });
        const dir = slackFilesDir(slackAppId, userId, 'C1', '111.222');
        const otherThreadDir = slackFilesDir(slackAppId, userId, 'C1', '333.444');
        await makeFile(dir);
        await makeFile(otherThreadDir);

        await app.service('sessions').archive(sessId, params({ id: userId }));

        expect(await exists(dir)).toBe(false);
        // Another thread's session of the same owner keeps its files.
        expect(await exists(otherThreadDir)).toBe(true);
      });

      it('still archives when the files cannot be deleted', async () => {
        const rm = vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('EACCES'));

        const result = await app.service('sessions').archive(sessId, params({ id: userId }));
        rm.mockRestore();

        expect(result.archived_at).toBeTruthy();
      });
    });

    it('removes session image rows when archiving', async () => {
      await db('session_images').insert({
        session_id: sessId,
        image_slug: 'arch-img',
        file_ext: '.png',
        media_type: 'image/png',
        alt_text: 'x',
        github_url: null,
        public_url: null,
        created_at: new Date().toISOString(),
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      expect(await db('session_images').where({ session_id: sessId }).first()).toBeUndefined();
    });

    it('stops agent, archives session, returns the session row', async () => {
      const result = await app.service('sessions').archive(sessId, params({ id: userId }));

      expect(stopSession).toHaveBeenCalledWith(sessId, expect.anything());
      expect(reviewStop).not.toHaveBeenCalled();
      expect(deleteSessionTasks).toHaveBeenCalledWith(sessId, expect.anything());
      expect(removeWorktree).toHaveBeenCalled();
      expect(result.id).toBe(sessId);
      expect(result.archived_at).toBeTruthy();
      expect(result.status).toBe('archived');
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.archived_at).toBeTruthy();
      expect(row.status).toBe('archived');
      expect(row.session_path).toBeNull();
    });

    it('trims messages to user and global session only when archiving', async () => {
      await db('session_messages').insert([
        {
          session_id: sessId,
          type: 'user',
          message_json: JSON.stringify({ type: 'user', content: 'hi' }),
        },
        {
          session_id: sessId,
          type: 'assistant',
          message_json: JSON.stringify({ type: 'assistant', blocks: [] }),
        },
        {
          session_id: sessId,
          type: 'system',
          subtype: 'status',
          message_json: JSON.stringify({ type: 'system', subtype: 'status' }),
        },
        {
          session_id: sessId,
          type: 'tool_call',
          message_json: JSON.stringify({ type: 'tool_call', id: 'x' }),
        },
      ]);

      await app.service('sessions').archive(sessId, params({ id: userId }));

      const types = await db('session_messages')
        .where({ session_id: sessId })
        .orderBy('id', 'asc')
        .pluck('type');
      expect(types).toEqual(['user', 'assistant']);
    });

    it('deletes a strong loop when the session is archived', async () => {
      const repo = await db('repos').first();
      await db('loops').insert({
        user_id: userId,
        repo_id: repo.id,
        repo_full_name: 'test/repo',
        name: 'Regular send',
        base_branch: 'main',
        prompt: 'ping',
        schedule_type: 'interval',
        interval_minutes: 60,
        timezone: 'UTC',
        enabled: true,
        single_session: true,
        created_from_session: true,
        session_id: sessId,
        create_new_branch: false,
        auto_push: false,
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      expect(await db('loops').where({ session_id: sessId })).toEqual([]);
    });

    it('keeps a weak loop so the next run can start a new session', async () => {
      const repo = await db('repos').first();
      const [loopId] = await db('loops').insert({
        user_id: userId,
        repo_id: repo.id,
        repo_full_name: 'test/repo',
        name: 'Standalone',
        base_branch: 'main',
        prompt: 'ping',
        schedule_type: 'interval',
        interval_minutes: 60,
        timezone: 'UTC',
        enabled: true,
        single_session: true,
        created_from_session: false,
        session_id: sessId,
        create_new_branch: false,
        auto_push: false,
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      const loops = await db('loops').where({ id: loopId });
      expect(loops).toHaveLength(1);
      expect(loops[0].session_id).toBe(sessId);
    });

    it('sets archived_at only after removeWorktree runs', async () => {
      removeWorktree.mockImplementationOnce(async () => {
        const row = await db('sessions').where({ id: sessId }).first();
        expect(row.archived_at).toBeFalsy();
        expect(row.status).toBe('archiving');
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));
    });

    it('rejects a second archive while one is in progress', async () => {
      let resolveRemove;
      const removing = new Promise((resolve) => {
        resolveRemove = resolve;
      });
      removeWorktree.mockImplementationOnce(() => removing);

      try {
        const first = app.service('sessions').archive(sessId, params({ id: userId }));
        await vi.waitFor(async () => {
          const row = await db('sessions').where({ id: sessId }).first();
          expect(row.status).toBe('archiving');
        });
        await expect(
          app.service('sessions').archive(sessId, params({ id: userId }))
        ).rejects.toThrow(/already being archived/);
        resolveRemove();
        await first;
      } finally {
        resolveRemove?.();
      }
    });

    it('archives when the session is still marked provisioning', async () => {
      await db('sessions').where({ id: sessId }).update({ status: 'provisioning' });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.archived_at).toBeTruthy();
      expect(row.status).toBe('archived');
      expect(removeWorktree).toHaveBeenCalled();
    });

    it('removes worktree by short_id when session_path is not set yet', async () => {
      await db('sessions').where({ id: sessId }).update({
        session_path: null,
        short_id: 'deadbeef',
        status: 'stopped',
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      expect(removeWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ id: sessId, short_id: 'deadbeef', session_path: null }),
        expect.objectContaining({ full_name: 'test/repo' }),
        { keepLocalBranch: true }
      );
      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.archived_at).toBeTruthy();
    });

    it('rejects with NotFound for an unknown id', async () => {
      await expect(
        app.service('sessions').archive(99999, params({ id: userId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects with NotFound when session belongs to another user', async () => {
      await expect(
        app.service('sessions').archive(sessId, params({ id: otherUserId }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects when not authenticated', async () => {
      await expect(app.service('sessions').archive(sessId, { provider: 'rest' })).rejects.toThrow(
        'Not authenticated'
      );
    });

    it('archives cursor sessions like claude sessions', async () => {
      await db('agents').where({ session_id: sessId, is_primary: 1 }).update({
        agent_sdk: 'cursor',
        cursor_agent_id: 'test-cursor-agent-id',
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      const row = await db('sessions').where({ id: sessId }).first();
      expect(row.archived_at).toBeTruthy();
    });
  });

  // ── removeByRepoId ─────────────────────────────────────────────────────────

  describe('removeByRepoId', () => {
    it('stops and soft-deletes all non-deleted sessions for the repo', async () => {
      const repo = await db('repos').where({ full_name: 'test/repo' }).first();

      const sess2 = await insertTestSession(db, {
        user_id: userId,
        repo_id: repo.id,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'second task',
        short_id: 'xyz789',
        status: 'stopped',
        session_path: null,
      });

      await app.service('sessions').removeByRepoId(repo.id);

      expect(stopSession).toHaveBeenCalledWith(sessId, expect.anything());
      expect(stopSession).toHaveBeenCalledWith(sess2, expect.anything());

      const s1 = await db('sessions').where({ id: sessId }).first();
      const s2 = await db('sessions').where({ id: sess2 }).first();
      expect(s1.archived_at).toBeTruthy();
      expect(s2.archived_at).toBeTruthy();
    });

    it('skips already soft-deleted sessions', async () => {
      const repo = await db('repos').where({ full_name: 'test/repo' }).first();
      await db('sessions').where({ id: sessId }).update({ archived_at: new Date().toISOString() });

      await app.service('sessions').removeByRepoId(repo.id);

      expect(stopSession).not.toHaveBeenCalled();
    });

    it('does nothing when the repo has no sessions', async () => {
      const [repoId] = await db('repos').insert({
        full_name: 'empty/repo',
        repo_path: '/tmp/empty',
      });

      await expect(app.service('sessions').removeByRepoId(repoId)).resolves.toBeUndefined();

      expect(stopSession).not.toHaveBeenCalled();
    });

    it('archives all users sessions when no user scope is passed (global repo delete)', async () => {
      const repo = await db('repos').where({ full_name: 'test/repo' }).first();

      const otherSessId = await insertTestSession(db, {
        user_id: otherUserId,
        repo_id: repo.id,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'bob task',
        short_id: 'bob123',
        status: 'stopped',
        session_path: null,
      });

      await app.service('sessions').removeByRepoId(repo.id);

      const alice = await db('sessions').where({ id: sessId }).first();
      const bob = await db('sessions').where({ id: otherSessId }).first();
      expect(alice.archived_at).toBeTruthy();
      expect(bob.archived_at).toBeTruthy();
      expect(stopSession).toHaveBeenCalledWith(otherSessId, expect.anything());
    });

    it('archives only the scoped user sessions (repo unlink)', async () => {
      const repo = await db('repos').where({ full_name: 'test/repo' }).first();

      const otherSessId = await insertTestSession(db, {
        user_id: otherUserId,
        repo_id: repo.id,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'bob task',
        short_id: 'bob123',
        status: 'stopped',
        session_path: null,
      });

      await app.service('sessions').removeByRepoId(repo.id, { user: { id: userId } });

      const alice = await db('sessions').where({ id: sessId }).first();
      const bob = await db('sessions').where({ id: otherSessId }).first();
      expect(alice.archived_at).toBeTruthy();
      expect(bob.archived_at).toBeFalsy();
      expect(stopSession).not.toHaveBeenCalledWith(otherSessId, expect.anything());
    });

    it('internal archive can archive another user session when provider is omitted', async () => {
      const otherSessId = await insertTestSession(db, {
        user_id: otherUserId,
        repo_id: (await db('repos').where({ full_name: 'test/repo' }).first()).id,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'bob task',
        short_id: 'bob456',
        status: 'stopped',
        session_path: null,
      });

      await app.service('sessions').archive(otherSessId);

      const row = await db('sessions').where({ id: otherSessId }).first();
      expect(row.archived_at).toBeTruthy();
    });
  });

  describe('remove (permanent delete)', () => {
    it('removes an archived session but keeps usage rows', async () => {
      const builderId = await db('agents')
        .where({ session_id: sessId, is_primary: 1 })
        .first()
        .then((r) => r.id);

      await db('session_messages').insert({
        session_id: sessId,
        type: 'user',
        message_json: JSON.stringify({ type: 'user', content: 'hi' }),
        agent_id: builderId,
      });

      const [usageId] = await db('usage').insert({
        session_id: sessId,
        user_id: userId,
        repo_full_name: 'test/repo',
        cost_usd: 1.25,
        agent_id: builderId,
      });

      await app.service('sessions').archive(sessId, params({ id: userId }));

      await app.service('sessions').remove(sessId, params({ id: userId }));

      expect(await db('sessions').where({ id: sessId }).first()).toBeUndefined();
      expect(await db('session_messages').where({ session_id: sessId })).toEqual([]);
      expect(await db('agents').where({ session_id: sessId })).toEqual([]);
      const usage = await db('usage').where({ id: usageId }).first();
      expect(usage).toBeTruthy();
      expect(usage.session_id).toBeNull();
      expect(usage.agent_id).toBeNull();
      expect(Number(usage.cost_usd)).toBe(1.25);
    });

    it('rejects when the session is not archived', async () => {
      await expect(app.service('sessions').remove(sessId, params({ id: userId }))).rejects.toThrow(
        /Archive the session/
      );
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Repos unlink — session scope (real sessions + repos services)
// ─────────────────────────────────────────────────────────────────────────────

describe('Repos service - unlink', () => {
  const db = createTestDb();

  let app;
  let userId;
  let otherUserId;
  let repoId;
  let aliceSessId;
  let bobSessId;

  beforeEach(async () => {
    vi.clearAllMocks();
    stopSession.mockResolvedValue(undefined);
    loadBaguetteConfig.mockResolvedValue(null);

    const result = await seedUserAndSession(db, {
      github_id: 1001,
      username: 'alice',
      shortId: 'abc123',
    });
    userId = result.user.id;
    repoId = result.repo.id;
    aliceSessId = result.sessId;

    await db('users').insert({
      github_id: 1002,
      username: 'bob',
      status: 'approved',
    });
    otherUserId = (await db('users').where({ username: 'bob' }).first()).id;

    await db('user_repos').insert([
      { user_id: userId, repo_id: repoId },
      { user_id: otherUserId, repo_id: repoId },
    ]);

    bobSessId = await insertTestSession(db, {
      user_id: otherUserId,
      repo_id: repoId,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'bob task',
      short_id: 'bob123',
      status: 'stopped',
      session_path: null,
    });

    app = makeApp(db);
    registerReposService(app);
    await app.setup();
  });

  it('does not archive another user sessions on the same repo', async () => {
    await app.service('repos').unlink(repoId, params({ id: userId }));

    const alice = await db('sessions').where({ id: aliceSessId }).first();
    const bob = await db('sessions').where({ id: bobSessId }).first();
    expect(alice.archived_at).toBeTruthy();
    expect(bob.archived_at).toBeFalsy();

    const aliceLink = await db('user_repos').where({ user_id: userId, repo_id: repoId }).first();
    expect(aliceLink).toBeUndefined();
    const bobLink = await db('user_repos').where({ user_id: otherUserId, repo_id: repoId }).first();
    expect(bobLink).toBeTruthy();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Standard CRUD: find, get, create
// ─────────────────────────────────────────────────────────────────────────────

function sessionData(overrides = {}) {
  return {
    repo_full_name: 'test/repo',
    base_branch: 'main',
    initial_prompt: 'Fix the bug',
    ...testSessionAgentDefaults,
    ...overrides,
  };
}

describe('Sessions service - find, get, create', () => {
  const db = createTestDb();

  let app;
  let repoId;
  let userId1;
  let userId2;
  let sessId1;
  let sessId2;

  beforeEach(async () => {
    vi.clearAllMocks();
    loadBaguetteConfig.mockResolvedValue(null);

    await db('users').insert([
      { github_id: 1001, username: 'alice', status: 'approved' },
      { github_id: 1002, username: 'bob', status: 'approved' },
    ]);
    userId1 = (await db('users').where({ username: 'alice' }).first()).id;
    userId2 = (await db('users').where({ username: 'bob' }).first()).id;

    await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
    repoId = (await db('repos').where({ full_name: 'test/repo' }).first()).id;

    sessId1 = await insertTestSession(db, {
      user_id: userId1,
      repo_id: repoId,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'Task for Alice',
      short_id: 'a1b2c3',
      status: 'active',
    });
    sessId2 = await insertTestSession(db, {
      user_id: userId2,
      repo_id: repoId,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'Task for Bob',
      short_id: 'd4e5f6',
      status: 'completed',
    });

    app = makeApp(db);
    await app.setup();
  });

  // ── find ───────────────────────────────────────────────────────────────────

  describe('find', () => {
    it('returns only sessions belonging to the authenticated user', async () => {
      const result = await app.service('sessions').find({ query: {}, ...params({ id: userId1 }) });

      const data = result.data ?? result;
      expect(data).toHaveLength(1);
      expect(data[0].id).toBe(sessId1);
      expect(data[0].user_id).toBe(userId1);
    });

    it('returns the correct sessions for each user independently', async () => {
      const r1 = await app.service('sessions').find({ query: {}, ...params({ id: userId1 }) });
      const r2 = await app.service('sessions').find({ query: {}, ...params({ id: userId2 }) });

      expect((r1.data ?? r1)[0].id).toBe(sessId1);
      expect((r2.data ?? r2)[0].id).toBe(sessId2);
    });

    it('returns empty list for a user with no sessions', async () => {
      await db('users').insert({
        github_id: 1003,
        username: 'carol',
        status: 'approved',
      });
      const carol = await db('users').where({ username: 'carol' }).first();

      const result = await app.service('sessions').find({ query: {}, ...params({ id: carol.id }) });

      expect(result.data ?? result).toHaveLength(0);
    });

    it('runs O(1) SQL queries regardless of page size (batching agent and cost lookups)', async () => {
      const realDb = await createMigratedTestDb();
      try {
        await realDb('users').insert({ github_id: 2001, username: 'alice', status: 'approved' });
        const aliceId = (await realDb('users').where({ username: 'alice' }).first()).id;
        await realDb('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
        const testRepoId = (await realDb('repos').where({ full_name: 'test/repo' }).first()).id;

        const sessionIds = [];
        for (let i = 0; i < 20; i++) {
          const id = await insertTestSession(realDb, {
            user_id: aliceId,
            repo_id: testRepoId,
            repo_full_name: 'test/repo',
            base_branch: 'main',
            initial_prompt: `Batch task ${i}`,
            short_id: `bat${String(i).padStart(3, '0')}`,
            status: 'active',
          });
          sessionIds.push(id);
        }

        const targetSessionId = sessionIds[0];
        const builderId = await getPrimaryBuilderAgentId(realDb, targetSessionId);
        const [reviewerId] = await realDb('agents').insert({
          session_id: targetSessionId,
          ref: 'r1',
          name: 'Reviewer',
          agent_type: 'reviewer',
          is_primary: 0,
          status: 'stopped',
          agent_sdk: 'claude',
          model: 'claude-sonnet-4-6',
          current_turn_id: 0,
        });
        await realDb('usage').insert({
          user_id: aliceId,
          session_id: targetSessionId,
          agent_id: builderId,
          repo_full_name: 'test/repo',
          model: 'claude-sonnet-4-6',
          input_tokens: 100,
          output_tokens: 50,
          cost_usd: 0.42,
        });

        const realApp = makeApp(realDb);
        await realApp.setup();

        let queryCount = 0;
        const onQuery = () => {
          queryCount += 1;
        };
        realDb.on('query', onQuery);
        let result;
        try {
          result = await realApp
            .service('sessions')
            .find({ query: { $limit: 20 }, ...params({ id: aliceId }) });
        } finally {
          realDb.off('query', onQuery);
        }

        const data = result.data ?? result;
        expect(data).toHaveLength(20);
        expect(queryCount).toBeLessThanOrEqual(10);

        const target = data.find((s) => s.id === targetSessionId);
        expect(target.builder_agent_id).toBe(builderId);
        expect(target.reviewer_agent_id).toBe(reviewerId);
        expect(target.agents).toHaveLength(2);
        const builderAgent = target.agents.find((a) => a.id === builderId);
        expect(builderAgent.cost_usd).toBeCloseTo(0.42);
      } finally {
        await realDb.destroy();
      }
    });

    it('supports filtering by status within the user scope', async () => {
      await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Another task',
        short_id: 'x9y8z7',
        status: 'completed',
      });

      const result = await app.service('sessions').find({
        query: { status: 'completed' },
        ...params({ id: userId1 }),
      });

      const data = result.data ?? result;
      expect(data).toHaveLength(1);
      expect(data[0].status).toBe('completed');
    });

    it('can look up a session by short_id', async () => {
      const result = await app.service('sessions').find({
        query: { short_id: 'a1b2c3' },
        ...params({ id: userId1 }),
      });

      const data = result.data ?? result;
      expect(data).toHaveLength(1);
      expect(data[0].id).toBe(sessId1);
    });

    it('embeds per-agent sdk/model/parent/cost fields for the sidebar tree', async () => {
      const primaryId = await getPrimaryBuilderAgentId(db, sessId1);
      const [subId] = await db('agents').insert({
        session_id: sessId1,
        name: 'tree-worker',
        agent_type: 'subagent',
        is_primary: 0,
        status: 'completed',
        agent_sdk: 'pi',
        model: 'glm-5.3',
        parent_agent_id: primaryId,
      });
      await db('usage').insert({
        session_id: sessId1,
        user_id: userId1,
        repo_full_name: 'test/repo',
        agent_id: primaryId,
        agent_sdk: 'claude',
        cost_usd: 0.25,
      });
      await db('usage').insert({
        session_id: sessId1,
        user_id: userId1,
        repo_full_name: 'test/repo',
        agent_id: primaryId,
        agent_sdk: 'claude',
        cost_usd: 0.125,
      });

      const result = await app.service('sessions').find({ query: {}, ...params({ id: userId1 }) });
      const session = (result.data ?? result).find((s) => s.id === sessId1);
      expect(session.agents).toHaveLength(2);

      const primary = session.agents.find((a) => a.is_primary === 1);
      expect(primary).toEqual(
        expect.objectContaining({
          id: primaryId,
          agent_sdk: 'claude',
          model: 'sonnet',
          cost_usd: 0.375,
          parent_agent_id: null,
        })
      );
      expect(primary.updated_at).toBeTruthy();

      const sub = session.agents.find((a) => a.id === subId);
      expect(sub).toEqual(
        expect.objectContaining({
          agent_type: 'subagent',
          agent_sdk: 'pi',
          model: 'glm-5.3',
          cost_usd: null,
          parent_agent_id: primaryId,
          updated_at: expect.anything(),
        })
      );
    });

    it('advances agent updated_at when the agent is patched', async () => {
      const primaryId = await getPrimaryBuilderAgentId(db, sessId1);
      const [subId] = await db('agents').insert({
        session_id: sessId1,
        name: 'stale-worker',
        agent_type: 'subagent',
        is_primary: 0,
        status: 'completed',
        agent_sdk: 'pi',
        model: 'glm-5.3',
        parent_agent_id: primaryId,
      });
      await db('agents').where({ id: subId }).update({ updated_at: '2020-01-01T00:00:00.000Z' });

      // External patch of an allowed field (subagent titles are not renameable).
      const retargeted = await app
        .service('agents')
        .patch(subId, { model: 'glm-5.4' }, params({ id: userId1 }));
      expect(retargeted.model).toBe('glm-5.4');
      expect(new Date(retargeted.updated_at).getTime()).toBeGreaterThan(
        new Date('2020-01-01T00:00:00.000Z').getTime()
      );

      // Internal patch (turn lifecycle status).
      await db('agents').where({ id: subId }).update({ updated_at: '2020-01-01T00:00:00.000Z' });
      const patched = await patchAgentInternal(app, subId, { status: 'running' }, userId1);
      expect(patched.status).toBe('running');
      expect(new Date(patched.updated_at).getTime()).toBeGreaterThan(
        new Date('2020-01-01T00:00:00.000Z').getTime()
      );

      const subAfter = await db('agents').where({ id: subId }).first();
      expect(new Date(subAfter.updated_at).getTime()).toBe(new Date(patched.updated_at).getTime());
    });

    it('rejects when not authenticated', async () => {
      await expect(app.service('sessions').find({ query: {}, provider: 'rest' })).rejects.toThrow(
        'Not authenticated'
      );
    });

    it('orders non-archived before archived, then by last activity (not pr_status)', async () => {
      const mergedRecentId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Merged PR',
        short_id: 'mrg111',
        status: 'completed',
        pr_status: 'merged',
        last_activity_at: '2026-03-01T00:00:00.000Z',
      });
      const staleActiveId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Older active',
        short_id: 'old222',
        status: 'completed',
        pr_status: 'open',
        last_activity_at: '2026-01-01T00:00:00.000Z',
      });
      await db('sessions').where({ id: sessId1 }).update({
        last_activity_at: '2026-02-01T00:00:00.000Z',
      });
      const archivedId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Archived',
        short_id: 'arc333',
        status: 'completed',
        archived_at: '2026-04-01T00:00:00.000Z',
        last_activity_at: '2026-05-01T00:00:00.000Z',
      });

      const result = await app.service('sessions').find({ query: {}, ...params({ id: userId1 }) });
      const ids = (result.data ?? result).map((s) => s.id);

      expect(ids.indexOf(archivedId)).toBeGreaterThan(ids.indexOf(mergedRecentId));
      expect(ids.indexOf(archivedId)).toBeGreaterThan(ids.indexOf(staleActiveId));
      expect(ids.slice(0, 3)).toEqual([mergedRecentId, sessId1, staleActiveId]);
      expect(ids[ids.length - 1]).toBe(archivedId);
    });

    it('honors $sort instead of default list ordering', async () => {
      const olderId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Older create',
        short_id: 'oldcrt',
        status: 'completed',
        created_at: '2026-01-01T00:00:00.000Z',
        last_activity_at: '2026-05-01T00:00:00.000Z',
      });
      const newerId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Newer create',
        short_id: 'newcrt',
        status: 'completed',
        created_at: '2026-03-01T00:00:00.000Z',
        last_activity_at: '2026-01-01T00:00:00.000Z',
      });

      const byActivity = await app.service('sessions').find({
        query: { $limit: 20 },
        ...params({ id: userId1 }),
      });
      const activityIds = (byActivity.data ?? byActivity).map((s) => s.id);
      expect(activityIds.indexOf(olderId)).toBeLessThan(activityIds.indexOf(newerId));

      const byCreated = await app.service('sessions').find({
        query: { $sort: { created_at: -1 }, $limit: 20 },
        ...params({ id: userId1 }),
      });
      const createdIds = (byCreated.data ?? byCreated).map((s) => s.id);
      expect(createdIds.indexOf(newerId)).toBeLessThan(createdIds.indexOf(olderId));
    });

    it('excludes archived sessions when include_archived is false', async () => {
      await db('sessions').where({ id: sessId1 }).update({
        archived_at: '2026-04-01T00:00:00.000Z',
      });
      const openId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Open',
        short_id: 'opn111',
        status: 'completed',
      });

      const hidden = await app.service('sessions').find({
        query: { include_archived: false },
        ...params({ id: userId1 }),
      });
      const shown = await app.service('sessions').find({
        query: { include_archived: true },
        ...params({ id: userId1 }),
      });

      expect((hidden.data ?? hidden).map((s) => s.id)).toEqual([openId]);
      expect((shown.data ?? shown).map((s) => s.id).sort()).toEqual([sessId1, openId].sort());
    });

    it('filters sessions by q on label and initial_prompt', async () => {
      await db('sessions').where({ id: sessId1 }).update({
        label: 'Alpha session',
        initial_prompt: 'ignored',
      });
      const betaId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        label: null,
        initial_prompt: 'Beta prompt',
        short_id: 'bet111',
        status: 'completed',
      });

      const byLabel = await app.service('sessions').find({
        query: { q: 'alpha' },
        ...params({ id: userId1 }),
      });
      expect((byLabel.data ?? byLabel).map((s) => s.id)).toEqual([sessId1]);

      const byPrompt = await app.service('sessions').find({
        query: { q: 'beta' },
        ...params({ id: userId1 }),
      });
      expect((byPrompt.data ?? byPrompt).map((s) => s.id)).toEqual([betaId]);
    });

    it('excludes loop runs when include_loop_runs is false', async () => {
      await db('sessions').where({ id: sessId1 }).update({ loop_id: 7 });
      const plainId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'Manual',
        short_id: 'man111',
        status: 'completed',
      });

      const result = await app.service('sessions').find({
        query: { include_loop_runs: false },
        ...params({ id: userId1 }),
      });
      expect((result.data ?? result).map((s) => s.id)).toEqual([plainId]);
    });

    it('excludes integration sessions when include_integration_sessions is false', async () => {
      const [integrationId] = await db('integrations').insert({
        type: 'telegram',
        name: 'Test Bot',
        enabled: 1,
        token_encrypted: 'enc',
        config_json: '{}',
      });
      const botSessId = await insertTestSession(db, {
        user_id: userId1,
        is_global: 1,
        repo_id: null,
        repo_full_name: '',
        base_branch: '',
        initial_prompt: 'From bot',
        short_id: 'bot111',
        status: 'completed',
        integration_id: integrationId,
      });

      const allResult = await app.service('sessions').find({
        query: {},
        ...params({ id: userId1 }),
      });
      expect((allResult.data ?? allResult).map((s) => s.id)).toContain(botSessId);

      const filteredResult = await app.service('sessions').find({
        query: { include_integration_sessions: false },
        ...params({ id: userId1 }),
      });
      expect((filteredResult.data ?? filteredResult).map((s) => s.id)).toEqual([sessId1]);
    });

    it('hides opted-out repos on all_sessions and keeps the same filter on later pages', async () => {
      const [hiddenRepoId] = await db('repos').insert({
        full_name: 'test/hidden',
        repo_path: '/tmp/hidden',
      });
      await db('user_repos').insert([
        { user_id: userId1, repo_id: repoId, show_in_all_sessions: 1 },
        { user_id: userId1, repo_id: hiddenRepoId, show_in_all_sessions: 0 },
      ]);
      const hiddenSessId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: hiddenRepoId,
        repo_full_name: 'test/hidden',
        base_branch: 'main',
        initial_prompt: 'Hidden repo',
        short_id: 'hid111',
        status: 'completed',
        last_activity_at: '2026-01-01T00:00:00.000Z',
      });
      await db('sessions').where({ id: sessId1 }).update({
        last_activity_at: '2026-03-01T00:00:00.000Z',
      });
      const extraIds = [];
      for (let i = 0; i < 3; i++) {
        const id = await insertTestSession(db, {
          user_id: userId1,
          repo_id: repoId,
          repo_full_name: 'test/repo',
          base_branch: 'main',
          initial_prompt: `Extra ${i}`,
          short_id: `ex${i}111`,
          status: 'completed',
          last_activity_at: `2026-02-0${i + 1}T00:00:00.000Z`,
        });
        extraIds.push(id);
      }

      const pageQuery = { all_sessions: true, include_archived: false, $limit: 2, $skip: 0 };
      const page1 = await app.service('sessions').find({
        query: pageQuery,
        ...params({ id: userId1 }),
      });
      const page2 = await app.service('sessions').find({
        query: { ...pageQuery, $skip: 2 },
        ...params({ id: userId1 }),
      });

      const page1Ids = (page1.data ?? page1).map((s) => s.id);
      const page2Ids = (page2.data ?? page2).map((s) => s.id);
      expect(page1.total).toBe(4);
      expect(page1Ids).toHaveLength(2);
      expect(page1Ids).not.toContain(hiddenSessId);
      expect(page2Ids).not.toContain(hiddenSessId);
      expect([...page1Ids, ...page2Ids].sort()).toEqual([sessId1, ...extraIds].sort());
    });

    it('filters by is_global and repo_id', async () => {
      const globalId = await insertTestSession(db, {
        user_id: userId1,
        repo_id: null,
        repo_full_name: '',
        is_global: 1,
        base_branch: '',
        initial_prompt: 'Global',
        short_id: 'glb111',
        status: 'completed',
      });

      const globalOnly = await app.service('sessions').find({
        query: { is_global: true },
        ...params({ id: userId1 }),
      });
      const repoOnly = await app.service('sessions').find({
        query: { repo_id: repoId },
        ...params({ id: userId1 }),
      });

      expect((globalOnly.data ?? globalOnly).map((s) => s.id)).toEqual([globalId]);
      expect((repoOnly.data ?? repoOnly).map((s) => s.id)).toEqual([sessId1]);
    });
  });

  // ── get ────────────────────────────────────────────────────────────────────

  describe('get', () => {
    it('returns the session when it belongs to the user', async () => {
      const session = await app.service('sessions').get(sessId1, params({ id: userId1 }));

      expect(session.id).toBe(sessId1);
      expect(session.initial_prompt).toBe('Task for Alice');
    });

    it("throws NotFound when getting another user's session", async () => {
      await expect(
        app.service('sessions').get(sessId2, params({ id: userId1 }))
      ).rejects.toBeNotFoundError();
    });

    it('throws NotFound for a non-existent id', async () => {
      await expect(
        app.service('sessions').get(99999, params({ id: userId1 }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects when not authenticated', async () => {
      await expect(app.service('sessions').get(sessId1, { provider: 'rest' })).rejects.toThrow(
        'Not authenticated'
      );
    });

    it('triggers a background PR status refresh when session has a pr_number', async () => {
      await db('sessions')
        .where({ id: sessId1 })
        .update({ pr_number: 7, pr_status: 'open', repo_full_name: 'test/repo' });
      getPRStatus.mockResolvedValueOnce('closed');

      await app.service('sessions').get(sessId1, params({ id: userId1 }));

      // Wait for the background promise to settle
      await new Promise((r) => setTimeout(r, 0));

      expect(getPRStatus).toHaveBeenCalledWith('test-token', 'test/repo', 7);
      const row = await db('sessions').where({ id: sessId1 }).first();
      expect(row.pr_status).toBe('closed');
    });

    it('does not patch when PR status has not changed', async () => {
      await db('sessions')
        .where({ id: sessId1 })
        .update({ pr_number: 7, pr_status: 'open', repo_full_name: 'test/repo' });
      getPRStatus.mockResolvedValueOnce('open');

      await app.service('sessions').get(sessId1, params({ id: userId1 }));
      await new Promise((r) => setTimeout(r, 0));

      expect(getPRStatus).toHaveBeenCalled();
      const row = await db('sessions').where({ id: sessId1 }).first();
      expect(row.pr_status).toBe('open');
    });

    it('skips PR status refresh when pr_number is null', async () => {
      await app.service('sessions').get(sessId1, params({ id: userId1 }));
      await new Promise((r) => setTimeout(r, 0));

      expect(getPRStatus).not.toHaveBeenCalled();
    });

    it('skips PR status refresh when pr_status is already merged', async () => {
      await db('sessions').where({ id: sessId1 }).update({ pr_number: 7, pr_status: 'merged' });

      await app.service('sessions').get(sessId1, params({ id: userId1 }));
      await new Promise((r) => setTimeout(r, 0));

      expect(getPRStatus).not.toHaveBeenCalled();
    });
  });

  // ── getDescription (public description page) ─────────────────────────────

  describe('getDescription', () => {
    const descriptionBody = 'Parity fix\n\n{{image:shot-a}}\n\n{{media:clip-a}}';

    beforeEach(async () => {
      await db('sessions')
        .where({ id: sessId1 })
        .update({ label: 'Dark/light parity', pr_description: descriptionBody });
      await db('session_images').insert([
        {
          session_id: sessId1,
          image_slug: 'shot-a',
          file_ext: '.png',
          media_type: 'image/png',
          alt_text: 'after',
          github_url: null,
          created_at: new Date().toISOString(),
        },
        {
          session_id: sessId1,
          image_slug: 'shot-unreferenced',
          file_ext: '.png',
          media_type: 'image/png',
          alt_text: 'not in the description',
          github_url: null,
          created_at: new Date().toISOString(),
        },
        {
          session_id: sessId1,
          image_slug: 'clip-a',
          file_ext: '.mp4',
          media_type: 'video/mp4',
          alt_text: 'demo clip',
          github_url: 'https://github.com/user-attachments/assets/clip-a',
          created_at: new Date().toISOString(),
        },
      ]);
    });

    it('returns the description projection for the owner', async () => {
      const result = await app.service('sessions').getDescription(sessId1, params({ id: userId1 }));

      expect(result).toMatchObject({
        id: sessId1,
        label: 'Dark/light parity',
        repo_full_name: 'test/repo',
        pr_description: descriptionBody,
        session_accessible: true,
      });
    });

    it('returns the description to any signed-in user even when not shared', async () => {
      const result = await app.service('sessions').getDescription(sessId1, params({ id: userId2 }));

      expect(result.pr_description).toBe(descriptionBody);
      expect(result.session_accessible).toBe(false);
    });

    it('marks a shared session accessible for another user', async () => {
      await db('sessions').where({ id: sessId1 }).update({ is_shared: 1 });

      const result = await app.service('sessions').getDescription(sessId1, params({ id: userId2 }));
      expect(result.session_accessible).toBe(true);
    });

    it('returns only the image rows the description references', async () => {
      const result = await app.service('sessions').getDescription(sessId1, params({ id: userId1 }));

      expect(result.images).toHaveLength(2);
      expect(result.images).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            image_slug: 'shot-a',
            file_ext: '.png',
            alt_text: 'after',
            github_url: null,
            media_type: 'image/png',
          }),
          expect.objectContaining({
            image_slug: 'clip-a',
            file_ext: '.mp4',
            alt_text: 'demo clip',
            github_url: 'https://github.com/user-attachments/assets/clip-a',
            media_type: 'video/mp4',
          }),
        ])
      );
    });

    it('rejects with NotFound for an unknown id', async () => {
      await expect(
        app.service('sessions').getDescription(99999, params({ id: userId1 }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects when not authenticated', async () => {
      await expect(
        app.service('sessions').getDescription(sessId1, { provider: 'rest' })
      ).rejects.toThrow('Not authenticated');
    });
  });

  // ── preview_url visibility ─────────────────────────────────────────────────

  describe('preview_url', () => {
    beforeEach(async () => {
      // sessId1 already has session_path=null; give it one for preview tests
      await db('sessions').where({ id: sessId1 }).update({ session_path: '/tmp/wt-preview' });
    });

    it('is set when baguette config has a services block', async () => {
      loadBaguetteConfig.mockResolvedValue({
        services: { api: { task: 'server', expose: 'PORT' } },
        session: { tasks: { server: { run: 'node api.js', ports: ['PORT'] } } },
      });

      const session = await app.service('sessions').get(sessId1, params({ id: userId1 }));

      expect(session.preview_url).toBeTruthy();
      expect(session.preview_url).toContain('session-a1b2c3');
    });

    it('is false when baguette config has no services block', async () => {
      loadBaguetteConfig.mockResolvedValue({ session: { tasks: { test: { run: 'npm test' } } } });

      const session = await app.service('sessions').get(sessId1, params({ id: userId1 }));

      expect(session.preview_url).toBeFalsy();
    });

    it('is false when config is null', async () => {
      loadBaguetteConfig.mockResolvedValue(null);

      const session = await app.service('sessions').get(sessId1, params({ id: userId1 }));

      expect(session.preview_url).toBeFalsy();
    });

    it('is false when session has no session_path', async () => {
      await db('sessions').where({ id: sessId2 }).update({ session_path: null });
      loadBaguetteConfig.mockResolvedValue({ session: { tasks: { test: { run: 'npm test' } } } });

      const session = await app.service('sessions').get(sessId2, params({ id: userId2 }));

      expect(session.preview_url).toBeFalsy();
      expect(loadBaguetteConfig).not.toHaveBeenCalled();
    });
  });

  // ── patch ──────────────────────────────────────────────────────────────────

  describe('patch', () => {
    it('serializes model_params objects before writing to SQLite', async () => {
      await app.service('sessions').patch(
        sessId1,
        {
          model: 'composer-2.5',
          model_params: [{ id: 'fast', value: 'false' }],
        },
        params({ id: userId1 })
      );
      const builder = await db('agents').where({ session_id: sessId1, is_primary: 1 }).first();
      expect(builder.model_params).toBe('[{"id":"fast","value":"false"}]');
    });

    it('updates status on own session via internal patch and returns the updated row', async () => {
      const session = await app
        .service('sessions')
        .patch(sessId1, { status: 'completed' }, { user: { id: userId1 } });

      expect(session.id).toBe(sessId1);
      expect(session.status).toBe('completed');
    });

    it('calls claude-agent.syncSessionSettingsFromPatch after patch', async () => {
      await app
        .service('sessions')
        .patch(sessId1, { status: 'completed' }, { user: { id: userId1 } });

      expect(syncSessionSettingsFromPatch).toHaveBeenCalledWith(
        sessId1,
        expect.objectContaining({ id: sessId1, status: 'completed' })
      );
    });

    it('strips restricted server-owned fields on external patch while allowing legitimate fields', async () => {
      const before = await db('sessions').where({ id: sessId1 }).first();
      const updated = await app.service('sessions').patch(
        sessId1,
        {
          session_path: '/tmp/pwn',
          user_id: 999,
          short_id: '../evil',
          archived_at: '2026-01-01T00:00:00.000Z',
          status: 'running',
          label: 'Allowed title',
          pr_description: 'Allowed PR body',
          is_shared: true,
          auto_push: false,
        },
        params({ id: userId1 })
      );

      expect(updated.label).toBe('Allowed title');
      expect(updated.pr_description).toBe('Allowed PR body');
      expect(updated.is_shared).toBe(true);
      expect(updated.auto_push).toBe(0);

      const after = await db('sessions').where({ id: sessId1 }).first();
      expect(after.session_path).toBe(before.session_path);
      expect(after.user_id).toBe(userId1);
      expect(after.short_id).toBe(before.short_id);
      expect(after.archived_at).toBeNull();
      expect(after.status).toBe(before.status);
    });

    it("throws NotFound when patching another user's session", async () => {
      await expect(
        app.service('sessions').patch(sessId2, { status: 'completed' }, params({ id: userId1 }))
      ).rejects.toBeNotFoundError();
    });

    it('throws NotFound for a non-existent id', async () => {
      await expect(
        app.service('sessions').patch(99999, { status: 'completed' }, params({ id: userId1 }))
      ).rejects.toBeNotFoundError();
    });

    it('rejects when not authenticated', async () => {
      await expect(
        app.service('sessions').patch(sessId1, { status: 'completed' }, { provider: 'rest' })
      ).rejects.toThrow('Not authenticated');
    });

    it('allows internal patch without user and avoids undefined user_id binding errors', async () => {
      const updated = await app.service('sessions').patch(sessId1, { status: 'completed' }, {});

      expect(updated.id).toBe(sessId1);
      expect(updated.status).toBe('completed');
    });

    it('persists review_agent_sdk from client patch', async () => {
      const updated = await app.service('sessions').patch(
        sessId1,
        {
          review_agent_sdk: 'cursor',
          review_model: 'composer',
          review_model_params: null,
        },
        params({ id: userId1 })
      );

      expect(updated.review_agent_sdk).toBe('cursor');
      expect(updated.review_model).toBe('composer');
    });

    it('clears builder agent resume ids when agent_sdk changes', async () => {
      await app.service('sessions').patch(
        sessId1,
        {
          agent_sdk: 'claude',
          claude_session_id: 'claude-thread-1',
          cursor_agent_id: 'cursor-thread-1',
        },
        { user: { id: userId1 } }
      );

      const updated = await app
        .service('sessions')
        .patch(sessId1, { agent_sdk: 'cursor' }, params({ id: userId1 }));

      expect(updated.agent_sdk).toBe('cursor');
      expect(updated.claude_session_id).toBeNull();
      expect(updated.cursor_agent_id).toBeNull();
    });

    it('clears builder agent resume ids when agent_config_id changes to a different sdk', async () => {
      const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
      const claudeId = await insertTestAgentConfig(db, userId1, {
        sdk: 'claude',
        apiKey: 'sk-ant',
      });
      const cursorId = await insertTestAgentConfig(db, userId1, {
        sdk: 'cursor',
        apiKey: 'cursor-key',
        apiKeyEnvVar: null,
        label: 'Cursor',
      });
      await app.service('sessions').patch(
        sessId1,
        {
          agent_config_id: claudeId,
          claude_session_id: 'claude-thread-1',
          cursor_agent_id: 'cursor-thread-1',
        },
        { user: { id: userId1 } }
      );

      const updated = await app
        .service('sessions')
        .patch(sessId1, { agent_config_id: cursorId }, params({ id: userId1 }));

      expect(updated.agent_sdk).toBe('cursor');
      expect(updated.claude_session_id).toBeNull();
      expect(updated.cursor_agent_id).toBeNull();
    });

    it('keeps builder agent resume ids when agent_config_id changes to the same sdk', async () => {
      const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
      const claudeA = await insertTestAgentConfig(db, userId1, {
        sdk: 'claude',
        apiKey: 'sk-ant-a',
        label: 'Claude A',
      });
      const claudeB = await insertTestAgentConfig(db, userId1, {
        sdk: 'claude',
        apiKey: 'sk-ant-b',
        label: 'Claude B',
      });
      await app.service('sessions').patch(
        sessId1,
        {
          agent_config_id: claudeA,
          claude_session_id: 'claude-thread-1',
        },
        { user: { id: userId1 } }
      );

      const updated = await app
        .service('sessions')
        .patch(sessId1, { agent_config_id: claudeB }, params({ id: userId1 }));

      expect(updated.agent_sdk).toBe('claude');
      expect(updated.agent_config_id).toBe(claudeB);
      expect(updated.claude_session_id).toBe('claude-thread-1');
    });
  });

  describe('sharing', () => {
    it('lets another user get a shared session and lists it under list_scope=shared', async () => {
      await app.service('sessions').patch(sessId1, { is_shared: true }, params({ id: userId1 }));

      const got = await app.service('sessions').get(sessId1, params({ id: userId2 }));
      expect(got.id).toBe(sessId1);
      expect(got.is_shared).toBe(true);
      expect(got.owner).toMatchObject({ id: userId1, username: 'alice' });

      const mine = await app.service('sessions').find({
        query: { list_scope: 'mine' },
        ...params({ id: userId2 }),
      });
      expect((mine.data ?? mine).map((s) => s.id)).not.toContain(sessId1);

      const shared = await app.service('sessions').find({
        query: { list_scope: 'shared' },
        ...params({ id: userId2 }),
      });
      expect((shared.data ?? shared).map((s) => s.id)).toContain(sessId1);

      const ownerMine = await app.service('sessions').find({
        query: { list_scope: 'mine' },
        ...params({ id: userId1 }),
      });
      expect((ownerMine.data ?? ownerMine).map((s) => s.id)).toContain(sessId1);
    });

    it('does not let a collaborator archive or patch settings', async () => {
      await db('sessions').where({ id: sessId1 }).update({ is_shared: 1 });
      await expect(
        app.service('sessions').archive(sessId1, params({ id: userId2 }))
      ).rejects.toBeNotFoundError();
      await expect(
        app.service('sessions').patch(sessId1, { label: 'hijack' }, params({ id: userId2 }))
      ).rejects.toBeNotFoundError();
    });

    it('isolates last_viewed_at per viewer', async () => {
      await db('sessions').where({ id: sessId1 }).update({ is_shared: 1 });
      const aliceViewed = '2026-03-01T00:00:00.000Z';
      const bobViewed = '2026-03-02T00:00:00.000Z';
      await app
        .service('sessions')
        .patch(sessId1, { last_viewed_at: aliceViewed }, params({ id: userId1 }));
      await app
        .service('sessions')
        .patch(sessId1, { last_viewed_at: bobViewed }, params({ id: userId2 }));

      const alice = await app.service('sessions').get(sessId1, params({ id: userId1 }));
      const bob = await app.service('sessions').get(sessId1, params({ id: userId2 }));
      expect(alice.last_viewed_at).toBe(aliceViewed);
      expect(bob.last_viewed_at).toBe(bobViewed);
      const ownerRow = await db('sessions').where({ id: sessId1 }).first();
      expect(ownerRow.last_viewed_at).toBe(aliceViewed);
    });

    it('upserts concurrent last_viewed_at patches without a primary-key error', async () => {
      await db('sessions').where({ id: sessId1 }).update({ is_shared: 1 });
      const first = '2026-03-01T00:00:00.000Z';
      const second = '2026-03-02T00:00:00.000Z';
      await Promise.all([
        app.service('sessions').patch(sessId1, { last_viewed_at: first }, params({ id: userId2 })),
        app.service('sessions').patch(sessId1, { last_viewed_at: second }, params({ id: userId2 })),
      ]);
      const bob = await app.service('sessions').get(sessId1, params({ id: userId2 }));
      expect([first, second]).toContain(bob.last_viewed_at);
      const rows = await db('session_user_state').where({
        session_id: sessId1,
        user_id: userId2,
      });
      expect(rows).toHaveLength(1);
    });
  });

  // ── create ─────────────────────────────────────────────────────────────────

  describe('create', () => {
    it('creates a session scoped to the authenticated user', async () => {
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      expect(session.user_id).toBe(userId1);
      expect(session.repo_full_name).toBe('test/repo');
      expect(session.base_branch).toBe('main');
    });

    it('snapshots MCP server defaults and applies create overrides', async () => {
      const [onId] = await db('user_mcp_servers').insert({
        user_id: userId1,
        name: 'docs',
        transport: 'http',
        url: 'https://mcp.example/docs',
        enabled: 1,
      });
      const [offId] = await db('user_mcp_servers').insert({
        user_id: userId1,
        name: 'logs',
        transport: 'sse',
        url: 'https://mcp.example/logs',
        enabled: 0,
      });
      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          mcp_servers: { [onId]: false, [offId]: true, 99999: true },
        }),
        params({ id: userId1 })
      );
      expect(session.mcp_servers).toEqual({
        [String(onId)]: false,
        [String(offId)]: true,
      });

      const patched = await app
        .service('sessions')
        .patch(session.id, { mcp_servers: { [onId]: true } }, params({ id: userId1 }));
      expect(patched.mcp_servers[String(onId)]).toBe(true);
      expect(patched.mcp_servers[String(offId)]).toBe(true);
    });

    it('applies user default_auto_load_skills when auto_load_skills is omitted', async () => {
      await db('users')
        .where({ id: userId1 })
        .update({ default_auto_load_skills: JSON.stringify(['Default A', 'Default B']) });
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));
      expect(session.auto_load_skills).toEqual(['Default A', 'Default B']);
    });

    it('applies user default usage limits when usage limit fields are omitted', async () => {
      await db('users').where({ id: userId1 }).update({
        default_usage_limit_action: 'wait',
      });
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));
      expect(session.usage_limit_action).toBe('wait');
    });

    it('does not apply account dollar cap when continue is sent without usage_limit', async () => {
      await db('users').where({ id: userId1 }).update({
        default_usage_limit_action: 'continue',
        default_usage_limit: 5,
      });
      const session = await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, usage_limit_action: 'continue' }),
          params({ id: userId1 })
        );
      expect(session.usage_limit_action).toBe('continue');
      expect(session.usage_limit).toBeNull();
    });

    it('respects explicit auto_load_skills over user defaults', async () => {
      await db('users')
        .where({ id: userId1 })
        .update({ default_auto_load_skills: JSON.stringify(['Default A']) });
      const session = await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, auto_load_skills: ['Chosen only'] }),
          params({ id: userId1 })
        );
      expect(session.auto_load_skills).toEqual(['Chosen only']);
    });

    it('does not apply user defaults to sessions spawned with loop_id', async () => {
      await db('users')
        .where({ id: userId1 })
        .update({ default_auto_load_skills: JSON.stringify(['Default A']) });
      const now = new Date().toISOString();
      const [loopId] = await db('loops').insert({
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        prompt: 'loop run',
        schedule_type: 'interval',
        interval_minutes: 60,
        enabled: 1,
        create_new_branch: 1,
        auto_push: 1,
        timezone: 'UTC',
        created_at: now,
        updated_at: now,
      });
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, loop_id: loopId }), { user: { id: userId1 } });
      expect(session.auto_load_skills).toEqual([]);
    });

    it('persists builder agent sdk and model at create', async () => {
      const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
      const cursorConfigId = await insertTestAgentConfig(db, userId1, {
        sdk: 'cursor',
        apiKey: 'cursor-test-key',
      });
      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          agent_config_id: cursorConfigId,
          agent_sdk: 'cursor',
          model: 'composer-2',
          model_params: '[{"id":"fast","value":"true"}]',
        }),
        params({ id: userId1 })
      );

      expect(session.agent_sdk).toBe('cursor');
      expect(session.model).toBe('composer-2');
      expect(session.model_params).toBe('[{"id":"fast","value":"true"}]');
    });

    it('does not create a reviewer agent from account defaults on session create', async () => {
      const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
      const cursorConfigId = await insertTestAgentConfig(db, userId1, {
        sdk: 'cursor',
        apiKey: 'cursor-test-key',
      });
      await db('users')
        .where({ id: userId1 })
        .update({
          reviewer_default_config_id: cursorConfigId,
          reviewer_default_model: JSON.stringify({ model: 'space-bunny-free', model_params: null }),
        });

      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const row = await db('sessions').where({ id: session.id }).first();
      expect(row.review_agent_config_id).toBeUndefined();
      expect(session.review_agent_config_id).toBeUndefined();
      const reviewer = await db('agents')
        .where({ session_id: session.id, agent_type: 'reviewer' })
        .first();
      expect(reviewer).toBeUndefined();
      const builder = await db('agents').where({ session_id: session.id, is_primary: 1 }).first();
      expect(builder).toBeTruthy();
    });

    it('generates 6-char lowercase alphanumeric short ids', () => {
      for (let i = 0; i < 30; i += 1) {
        expect(generateSessionShortId()).toMatch(/^[a-z0-9]{6}$/);
      }
    });

    it('ignores client-supplied short_id on external create and generates a safe server-side short_id', async () => {
      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          short_id: '../../tmp/x',
          user_id: 999,
          status: 'running',
        }),
        params({ id: userId1 })
      );

      expect(session.user_id).toBe(userId1);
      expect(session.short_id).toBeUndefined();
      const row = await db('sessions').where({ id: session.id }).first();
      expect(row.short_id).toMatch(/^[a-z0-9]{6}$/);
      expect(row.short_id).not.toBe('../../tmp/x');
    });

    it('rejects invalid short_id on internal create', async () => {
      await expect(
        app
          .service('sessions')
          .create(sessionData({ repo_id: repoId, short_id: '../evil' }), { user: { id: userId1 } })
      ).rejects.toThrow('Invalid session short_id');
    });

    it('auto-generates short_id if not provided', async () => {
      const data = sessionData({ repo_id: repoId });
      delete data.short_id;

      const session = await app.service('sessions').create(data, params({ id: userId1 }));

      // short_id is internal — never returned to clients, but stored for name derivation.
      expect(session.short_id).toBeUndefined();
      const row = await db('sessions').where({ id: session.id }).first();
      expect(row.short_id).toMatch(/^[a-z0-9]{6}$/);
    });

    it('regenerates the short_id when a random candidate is already taken', async () => {
      const takenShortId = 'zz9xk2';
      await insertTestSession(db, {
        user_id: userId1,
        repo_id: repoId,
        repo_full_name: 'test/repo',
        base_branch: 'main',
        initial_prompt: 'taken id',
        short_id: takenShortId,
        status: 'stopped',
      });

      const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
      const takenBytes = [...takenShortId].map((c) => alphabet.indexOf(c));
      const realRandomBytes = crypto.randomBytes.bind(crypto);
      let drawn = 0;
      const randomBytesSpy = vi.spyOn(crypto, 'randomBytes').mockImplementation((count) => {
        const buf = realRandomBytes(count);
        // Reproduce the taken id over the first candidate's 5 one-byte draws,
        // then fall through to the real RNG for the retry attempt.
        for (let i = 0; i < count && drawn < takenBytes.length; i += 1) {
          buf[i] = takenBytes[drawn];
          drawn += 1;
        }
        return buf;
      });

      try {
        const session = await app
          .service('sessions')
          .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));
        const row = await db('sessions').where({ id: session.id }).first();
        expect(row.short_id).toMatch(/^[a-z0-9]{6}$/);
        expect(row.short_id).not.toBe(takenShortId);
      } finally {
        randomBytesSpy.mockRestore();
      }
    });

    it('ignores user_id in data and always uses the authenticated user', async () => {
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, user_id: userId2 }), params({ id: userId1 }));

      expect(session.user_id).toBe(userId1);
    });

    it('persists the session so it can be retrieved via find', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const found = await app.service('sessions').find({
        query: { id: created.id },
        ...params({ id: userId1 }),
      });

      expect((found.data ?? found)[0].id).toBe(created.id);
    });

    it('emits turn:start when onTurnStart runs', async () => {
      const handler = vi.fn();
      app.service('sessions').on('turn:start', handler);

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      handler.mockClear();

      await app.service('sessions').onTurnStart(created.id);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({
        session_id: created.id,
        user_id: userId1,
      });
    });

    it('resolveSessionFromData keeps preset resolvedSession without calling get', async () => {
      const get = vi.fn();
      const session = { id: 42 };
      const context = {
        data: {},
        params: { user: { id: 1 }, resolvedSession: session },
        service: { get },
      };
      await resolveSessionFromData(context);
      expect(get).not.toHaveBeenCalled();
      expect(context.params.resolvedSession).toBe(session);
    });

    it('emits turn:complete when onTurnComplete runs', async () => {
      const handler = vi.fn();
      app.service('sessions').on('turn:complete', handler);

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      handler.mockClear();

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'completed' });
      await app.service('sessions').onTurnComplete(created.id);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({
        session_id: created.id,
        user_id: userId1,
      });
    });

    it('runs auto-push before flushing queued turns and emits turn:complete last', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'completed' });

      const sessionsSvc = app.service('sessions');
      const order = [];
      vi.spyOn(sessionsSvc, 'maybeAutoPushAfterTurn').mockImplementation(async () => {
        order.push('auto-push');
      });
      vi.spyOn(sessionsSvc, 'flushNextQueuedTurn').mockImplementation(async () => {
        order.push('flush');
      });

      const turnEvents = [];
      sessionsSvc.on('turn:complete', () => turnEvents.push('turn:complete'));

      await sessionsSvc.onTurnComplete(created.id);

      expect(order).toEqual(['auto-push', 'flush']);
      expect(turnEvents).toEqual(['turn:complete']);
    });

    it('does not auto-push when provisioning finishes before any builder turn', async () => {
      const gitStatusSpy = vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 2,
        commitsSinceReview: 0,
      });
      const pushSpy = vi.spyOn(app.service('sessions'), 'push');

      await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, initial_prompt: 'Start work' }),
          params({ id: userId1 })
        );

      expect(pushSpy).not.toHaveBeenCalled();
      pushSpy.mockRestore();
      gitStatusSpy.mockRestore();
    });

    it('does not flush queued turns after provision when an initial prompt was sent', async () => {
      const sessionsSvc = app.service('sessions');
      const flushSpy = vi.spyOn(sessionsSvc, 'flushNextQueuedTurn');

      await sessionsSvc.create(
        sessionData({ repo_id: repoId, initial_prompt: 'First turn prompt' }),
        params({ id: userId1 })
      );

      expect(flushSpy).not.toHaveBeenCalled();
      flushSpy.mockRestore();
    });

    it('flushes queued turns for every builder after provision when there is no initial prompt', async () => {
      const sessionsSvc = app.service('sessions');
      const flushSpy = vi.spyOn(sessionsSvc, 'flushNextQueuedTurn');

      const created = await sessionsSvc.create(
        sessionData({ repo_id: repoId, initial_prompt: '' }),
        params({ id: userId1 })
      );

      const builders = await db('agents')
        .where({ session_id: created.id, agent_type: 'builder' })
        .orderBy('id', 'asc');
      expect(flushSpy).toHaveBeenCalledTimes(builders.length);
      for (const builder of builders) {
        expect(flushSpy).toHaveBeenCalledWith(created.id, builder.id);
      }
      flushSpy.mockRestore();
    });

    it('skips auto-push when auto_push is off', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-auto-push-off',
        auto_push: 0,
        status: 'completed',
        label: 'No push',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 3,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push');
      await app.service('sessions').onTurnComplete(created.id);
      expect(pushSpy).not.toHaveBeenCalled();
      pushSpy.mockRestore();
    });

    it('skips auto-push when there are no commits and PR metadata is in sync', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const syncedAt = new Date().toISOString();
      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-auto-push-no-commits',
        auto_push: 1,
        status: 'completed',
        label: 'Title only',
        pr_description: 'Body without new commits',
        pr_number: 42,
        last_pushed_at: syncedAt,
        pr_metadata_updated_at: syncedAt,
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push');
      await app.service('sessions').onTurnComplete(created.id);
      expect(pushSpy).not.toHaveBeenCalled();
      pushSpy.mockRestore();
    });

    it('auto-pushes when PR metadata changed but there are no new commits', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions')
        .where({ id: created.id })
        .update({
          session_path: '/tmp/wt-auto-push-pr-metadata',
          auto_push: 1,
          status: 'completed',
          label: 'Updated title',
          pr_description: 'Updated body',
          pr_number: 42,
          last_pushed_at: new Date(Date.now() - 60_000).toISOString(),
          pr_metadata_updated_at: new Date().toISOString(),
        });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push').mockResolvedValue({ ok: true });
      await app.service('sessions').onTurnComplete(created.id);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      pushSpy.mockRestore();
    });

    it('does not auto-push a continued session whose PR metadata was only loaded from GitHub', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      getOpenPR.mockResolvedValueOnce({
        number: 42,
        html_url: 'https://github.com/test/repo/pull/42',
        title: 'Feature PR',
        base_ref: 'develop',
        draft: false,
      });

      const created = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      await db('sessions')
        .where({ id: created.id })
        .update({ session_path: '/tmp/wt-continue-no-push', auto_push: 1, status: 'completed' });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push');
      await app.service('sessions').onTurnComplete(created.id);
      expect(pushSpy).not.toHaveBeenCalled();
      pushSpy.mockRestore();
    });

    it('auto-pushes a continued session when there are commits even if metadata was only loaded', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      getOpenPR.mockResolvedValueOnce({
        number: 42,
        html_url: 'https://github.com/test/repo/pull/42',
        title: 'Feature PR',
        base_ref: 'develop',
        draft: false,
      });

      const created = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      await db('sessions')
        .where({ id: created.id })
        .update({ session_path: '/tmp/wt-continue-commits', auto_push: 1, status: 'completed' });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 2,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push').mockResolvedValue({ ok: true });
      await app.service('sessions').onTurnComplete(created.id);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      pushSpy.mockRestore();
    });

    it('auto-pushes when a secondary builder completes a turn', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const primary = await db('agents').where({ session_id: created.id, is_primary: 1 }).first();
      const [extraId] = await db('agents').insert({
        session_id: created.id,
        ref: 2,
        name: 'Extra',
        agent_type: 'builder',
        is_primary: 0,
        status: 'completed',
        agent_sdk: primary.agent_sdk,
        model: primary.model,
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
      });

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-extra-builder',
        auto_push: 1,
        status: 'completed',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 2,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push').mockResolvedValue({ ok: true });
      await app.service('sessions').onTurnComplete(created.id, extraId);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      pushSpy.mockRestore();
    });

    it('does not auto-push when a subagent completes a turn', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const primary = await db('agents').where({ session_id: created.id, is_primary: 1 }).first();
      const [subagentId] = await db('agents').insert({
        session_id: created.id,
        ref: 2,
        name: 'Sub',
        agent_type: 'subagent',
        is_primary: 0,
        status: 'completed',
        agent_sdk: primary.agent_sdk,
        model: primary.model,
        model_params: primary.model_params,
        agent_config_id: primary.agent_config_id,
      });

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-subagent',
        auto_push: 1,
        status: 'completed',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 2,
        commitsSinceReview: 0,
      });

      const pushSpy = vi.spyOn(app.service('sessions'), 'push');
      await app.service('sessions').onTurnComplete(created.id, subagentId);
      expect(pushSpy).not.toHaveBeenCalled();
      pushSpy.mockRestore();
    });

    it('posts an auto_push_failed status message when post-turn auto-push fails', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'completed' });
      const primary = await db('agents').where({ session_id: created.id, is_primary: 1 }).first();

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-auto-push-fail',
        auto_push: 1,
        status: 'completed',
      });

      const gitStatusSpy = vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 1,
        commitsSinceReview: 0,
      });
      const conflictErr = new Error('Push failed due to a conflict');
      conflictErr.data = { conflict: true };
      const pushSpy = vi.spyOn(app.service('sessions'), 'push').mockRejectedValueOnce(conflictErr);

      await app.service('sessions').onTurnComplete(created.id, primary.id);

      const rows = await db('session_messages')
        .where({ session_id: created.id, type: 'system', subtype: 'status' })
        .orderBy('id', 'desc');
      const statusRow = rows.find((r) => {
        const parsed = JSON.parse(r.message_json || '{}');
        return parsed.auto_push_failed === true;
      });
      expect(statusRow).toBeDefined();
      expect(statusRow.agent_id).toBe(primary.id);
      const parsed = JSON.parse(statusRow.message_json);
      expect(parsed.auto_push_failed).toBe(true);
      expect(parsed.auto_push_error).toBe('Push failed due to a conflict');
      expect(parsed.auto_push_conflict).toBe(true);

      pushSpy.mockRestore();
      gitStatusSpy.mockRestore();
    });

    it('syncs PR metadata without git push when there are no new commits', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions')
        .where({ id: created.id })
        .update({
          session_path: '/tmp/wt-metadata-only-push',
          label: 'Title',
          pr_description: 'Body',
          pr_number: 7,
          last_pushed_at: new Date(Date.now() - 60_000).toISOString(),
          pr_metadata_updated_at: new Date().toISOString(),
        });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();
      vi.mocked(getOpenPRByNumber).mockResolvedValueOnce({
        title: 'Title',
        body: '',
        base: { ref: 'main' },
      });

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitPush).not.toHaveBeenCalled();
      expect(upsertPR).toHaveBeenCalledTimes(1);
      expect(upsertPR).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          baseBranch: sessionRow.base_branch,
          currentBaseBranch: 'main',
        })
      );
    });

    it('push with createPr false does not create a PR for a session without one', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-no-pr-push',
        label: 'Title',
        pr_description: 'Body',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      const result = await app.service('sessions').push(
        { id: created.id, createPr: false },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(result).toEqual({ ok: true });
      expect(gitPush).not.toHaveBeenCalled();
      expect(upsertPR).not.toHaveBeenCalled();
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.pr_number).toBeNull();
      expect(row.last_pushed_at).toBeNull();
    });

    it('push to an alternate branch still runs git push when the session branch has no unpushed commits', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-alt-branch-push',
        remote_branch: 'session-feature',
        local_branch: 'session-feature-local',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitCommitsToPush).mockResolvedValueOnce(2);
      vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: 'development' });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, branch: 'development', createPr: false, syncPr: false },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitCommitsToPush).toHaveBeenCalledWith(expect.any(String), 'development', {
        missingOriginRefMeansUnpushed: true,
      });
      expect(gitPush).toHaveBeenCalledTimes(1);
      expect(gitPush).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({ branch: 'development' })
      );
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.remote_branch).toBe('session-feature');
    });

    it('push to an alternate branch runs git push when origin/<target> is unknown locally', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-alt-missing-origin-ref',
        remote_branch: 'session-feature',
        local_branch: 'session-feature-local',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitCommitsToPush).mockImplementationOnce(async (_cwd, _branch, options) => {
        return options?.missingOriginRefMeansUnpushed ? 1 : 0;
      });
      vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: 'development' });
      vi.mocked(gitPush).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, branch: 'development', createPr: false, syncPr: false },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitCommitsToPush).toHaveBeenCalledWith(expect.any(String), 'development', {
        missingOriginRefMeansUnpushed: true,
      });
      expect(gitPush).toHaveBeenCalledTimes(1);
    });

    it('push with source_branch counts and pushes that ref without changing the session branch', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-source-branch-push',
        remote_branch: 'session-feature',
        local_branch: 'session-feature-local',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitCommitsToPush).mockResolvedValueOnce(2);
      vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: 'development' });
      vi.mocked(gitPush).mockClear();
      const ffSpy = vi.spyOn(sessionPushWorktree, 'fastForwardWorktreeToSourceBranch');

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        {
          id: created.id,
          branch: 'development',
          source_branch: 'baguette/subagent/9',
          createPr: false,
          syncPr: false,
        },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitCommitsToPush).toHaveBeenCalledWith(expect.any(String), 'development', {
        missingOriginRefMeansUnpushed: true,
        localRef: 'baguette/subagent/9',
      });
      expect(gitPush).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          branch: 'development',
          sourceBranch: 'baguette/subagent/9',
        })
      );
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.remote_branch).toBe('session-feature');
      expect(ffSpy).not.toHaveBeenCalled();
      ffSpy.mockRestore();
    });

    describe('push source_branch onto the session branch', () => {
      const SESSION_BRANCH = 'session-feature';
      const SOURCE_BRANCH = 'baguette/subagent/9';
      let execAsync;
      let git;
      let testDir;
      let workPath;
      let sourceTip;
      let sessionBaseSha;

      beforeAll(async () => {
        const { execFile: realExecFile } = await vi.importActual('child_process');
        execAsync = promisify(realExecFile);
        git = (cwd, ...args) => execAsync('git', args, { cwd, stdio: 'pipe' });

        testDir = await fs.promises.mkdtemp(path.join(tmpdir(), 'baguette-session-push-ff-'));
        const remotePath = path.join(testDir, 'remote.git');
        workPath = path.join(testDir, 'work');

        await execAsync('git', ['init', '--bare', remotePath], { stdio: 'pipe' });
        await execAsync('git', ['clone', remotePath, workPath], { stdio: 'pipe' });
        await git(workPath, 'config', 'user.email', 'test@test.com');
        await git(workPath, 'config', 'user.name', 'Test');
        await git(workPath, 'checkout', '-b', 'main');
        await fs.promises.writeFile(path.join(workPath, 'README.md'), '# Test\n');
        await git(workPath, 'add', '.');
        await git(workPath, 'commit', '-m', 'init');
        await git(workPath, 'push', '-u', 'origin', 'main');

        await git(workPath, 'checkout', '-b', SESSION_BRANCH);
        await fs.promises.writeFile(path.join(workPath, 'session.txt'), 'session\n');
        await git(workPath, 'add', '.');
        await git(workPath, 'commit', '-m', 'session base');
        sessionBaseSha = (
          await execAsync('git', ['rev-parse', 'HEAD'], { cwd: workPath, stdio: 'pipe' })
        ).stdout.trim();

        await git(workPath, 'checkout', '-b', SOURCE_BRANCH);
        await fs.promises.writeFile(path.join(workPath, 'subagent.txt'), 'sub\n');
        await git(workPath, 'add', '.');
        await git(workPath, 'commit', '-m', 'subagent work');
        sourceTip = (
          await execAsync('git', ['rev-parse', 'HEAD'], { cwd: workPath, stdio: 'pipe' })
        ).stdout.trim();

        await git(workPath, 'checkout', SESSION_BRANCH);
      });

      afterAll(async () => {
        if (testDir) {
          await fs.promises.rm(testDir, { recursive: true, force: true });
        }
      });

      beforeEach(async () => {
        vi.mocked(gitCommitsToPush).mockResolvedValue(1);
        const { execFile: realExecFile } = await vi.importActual('node:child_process');
        const execFileAsync = promisify(realExecFile);
        vi.spyOn(sessionPushWorktree, 'fastForwardWorktreeToSourceBranch').mockImplementation(
          async (worktreePath, sourceBranch) => {
            const gitInWorktree = (args) =>
              execFileAsync('git', ['-C', worktreePath, ...args], { stdio: 'pipe' });
            const { stdout: statusOut } = await gitInWorktree(['status', '--porcelain']);
            if (statusOut.trim()) {
              throw new BadRequest(
                'Cannot push a source branch onto the session branch while the worktree has uncommitted changes'
              );
            }
            let sourceSha;
            try {
              const { stdout } = await gitInWorktree(['rev-parse', '--verify', sourceBranch]);
              sourceSha = stdout.trim();
            } catch {
              throw new BadRequest(`Source branch not found: ${sourceBranch}`);
            }
            try {
              await gitInWorktree(['merge-base', '--is-ancestor', 'HEAD', sourceSha]);
            } catch {
              throw new BadRequest(
                'Cannot fast-forward the session worktree to the source branch: the source ref is not ahead of the current checkout'
              );
            }
            await gitInWorktree(['merge', '--ff-only', sourceBranch]);
          }
        );
      });

      async function resetSessionBehindSource() {
        await git(workPath, 'checkout', SESSION_BRANCH);
        await execAsync('git', ['reset', '--hard', sessionBaseSha], {
          cwd: workPath,
          stdio: 'pipe',
        });
        await git(workPath, 'clean', '-fd');
      }

      async function createSessionRow() {
        await db('repos')
          .where({ id: repoId })
          .update({ origin: 'https://github.com/test/repo.git' });

        const created = await app
          .service('sessions')
          .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

        await db('sessions').where({ id: created.id }).update({
          session_path: workPath,
          remote_branch: SESSION_BRANCH,
          local_branch: SESSION_BRANCH,
        });

        return db('sessions').where({ id: created.id }).first();
      }

      async function pushOntoSessionBranch(sessionRow, extra = {}) {
        return app.service('sessions').push(
          {
            id: sessionRow.id,
            source_branch: SOURCE_BRANCH,
            createPr: false,
            syncPr: false,
            ...extra,
          },
          {
            provider: undefined,
            user: { id: userId1 },
            resolvedSession: sessionRow,
          }
        );
      }

      it('fast-forwards the checkout before gitPush', async () => {
        await resetSessionBehindSource();

        vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: SESSION_BRANCH });
        vi.mocked(gitPush).mockClear();

        const headBefore = (
          await execAsync('git', ['rev-parse', 'HEAD'], { cwd: workPath, stdio: 'pipe' })
        ).stdout.trim();
        expect(headBefore).toBe(sessionBaseSha);

        const sessionRow = await createSessionRow();
        await pushOntoSessionBranch(sessionRow);

        const headAfter = (
          await execAsync('git', ['rev-parse', 'HEAD'], { cwd: workPath, stdio: 'pipe' })
        ).stdout.trim();
        expect(headAfter).toBe(sourceTip);
        expect(gitPush).toHaveBeenCalledTimes(1);
      });

      it('aborts with a dirty worktree and does not gitPush', async () => {
        await resetSessionBehindSource();
        await fs.promises.writeFile(path.join(workPath, 'dirty.txt'), 'wip\n');

        vi.mocked(gitPush).mockClear();

        const sessionRow = await createSessionRow();
        await expect(pushOntoSessionBranch(sessionRow)).rejects.toBeInstanceOf(BadRequest);
        expect(gitPush).not.toHaveBeenCalled();

        await git(workPath, 'clean', '-fd');
      });

      it('aborts when the source is not a fast-forward and does not gitPush', async () => {
        await git(workPath, 'checkout', SESSION_BRANCH);
        await fs.promises.writeFile(path.join(workPath, 'diverge.txt'), 'parent\n');
        await git(workPath, 'add', '.');
        await git(workPath, 'commit', '-m', 'diverged parent commit');

        vi.mocked(gitPush).mockClear();

        const sessionRow = await createSessionRow();
        await expect(pushOntoSessionBranch(sessionRow)).rejects.toBeInstanceOf(BadRequest);
        expect(gitPush).not.toHaveBeenCalled();
      });
    });

    it('push to an alternate branch does not patch remote_branch', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-alt-branch-no-retarget',
        remote_branch: 'my-session-branch',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 3,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: 'development' });
      vi.mocked(gitPush).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, branch: 'development' },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.remote_branch).toBe('my-session-branch');
    });

    it('push with syncPr false does not sync an existing PR', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-syncpr-false',
        label: 'Title',
        pr_description: 'Body',
        pr_number: 7,
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, createPr: false, syncPr: false },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitPush).not.toHaveBeenCalled();
      expect(upsertPR).not.toHaveBeenCalled();
    });

    it('push with createPr false still syncs an existing PR', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-existing-pr-push',
        label: 'Title',
        pr_description: 'Body',
        pr_number: 7,
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();
      vi.mocked(getOpenPRByNumber).mockResolvedValueOnce({
        title: 'Title',
        body: '',
        base: { ref: 'main' },
      });

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, createPr: false },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitPush).not.toHaveBeenCalled();
      expect(upsertPR).toHaveBeenCalledTimes(1);
      expect(upsertPR).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ prNumber: 7 })
      );
    });

    it('push rejects PR sync when the session PR is merged without createNewPullRequest', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-merged-pr-push',
        label: 'Title',
        pr_number: 9,
        pr_status: 'merged',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 1,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockResolvedValueOnce({ ok: true, branch: 'feature' });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await expect(
        app.service('sessions').push(
          { id: created.id },
          {
            provider: undefined,
            user: { id: userId1 },
            resolvedSession: sessionRow,
          }
        )
      ).rejects.toMatchObject({
        message: expect.stringContaining('merged'),
        data: { merged_pr: true },
      });

      expect(upsertPR).not.toHaveBeenCalled();
    });

    it('push refreshes stored closed PR status from GitHub and syncs when reopened', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-closed-reopened-pr',
        label: 'Title',
        pr_number: 12,
        pr_status: 'closed',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();
      vi.mocked(getPRStatus).mockResolvedValueOnce('open');
      vi.mocked(getOpenPRByNumber).mockResolvedValueOnce({
        title: 'Title',
        body: '',
        base: { ref: 'main' },
      });

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(getPRStatus).toHaveBeenCalledWith('test-token', 'test/repo', 12);
      expect(upsertPR).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ prNumber: 12 })
      );
      expect(upsertPR).not.toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ prNumber: null })
      );
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.pr_status).toBe('open');
    });

    it('push with createNewPullRequest opens a new PR when the old one was merged', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-new-pr-after-merge',
        label: 'New title',
        pr_description: 'Body',
        pr_number: 9,
        pr_status: 'merged',
        remote_branch: 'feature',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();
      vi.mocked(upsertPR).mockResolvedValueOnce({ url: 'https://github.com/pr/99', number: 99 });

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id, createNewPullRequest: true },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(upsertPR).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ prNumber: null, head: 'feature' })
      );
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.pr_number).toBe(99);
      expect(row.pr_status).toBe('open');
    });

    it('posts auto_push_merged_pr when post-turn auto-push hits a merged PR', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'completed' });
      const primary = await db('agents').where({ session_id: created.id, is_primary: 1 }).first();

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-auto-push-merged-pr',
        auto_push: 1,
        status: 'completed',
        pr_number: 3,
        pr_status: 'merged',
        label: 'Title',
      });

      const gitStatusSpy = vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 1,
        commitsSinceReview: 0,
      });
      const mergedErr = new BadRequest('Pull request #3 is merged. Create a new pull request');
      mergedErr.data = { merged_pr: true, pr_status: 'merged' };
      const pushSpy = vi.spyOn(app.service('sessions'), 'push').mockRejectedValueOnce(mergedErr);

      await app.service('sessions').onTurnComplete(created.id, primary.id);

      const rows = await db('session_messages')
        .where({ session_id: created.id, type: 'system', subtype: 'status' })
        .orderBy('id', 'desc');
      const statusRow = rows.find((r) => {
        const parsed = JSON.parse(r.message_json || '{}');
        return parsed.auto_push_merged_pr === true;
      });
      expect(statusRow).toBeDefined();
      const parsed = JSON.parse(statusRow.message_json);
      expect(parsed.auto_push_merged_pr).toBe(true);
      expect(parsed.auto_push_failed).toBe(true);

      pushSpy.mockRestore();
      gitStatusSpy.mockRestore();
    });

    it('push without createPr creates a PR when the session has none', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-create-pr-push',
        label: 'Title',
        pr_description: 'Body',
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(gitPush).not.toHaveBeenCalled();
      expect(upsertPR).toHaveBeenCalledTimes(1);
      expect(upsertPR).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ prNumber: null, baseBranch: 'main' })
      );
      const row = await db('sessions').where({ id: created.id }).first();
      expect(row.pr_number).toBe(1);
      expect(row.pr_status).toBe('open');
    });

    it('attaches referenced session images and swaps placeholders while pushing', async () => {
      await db('repos')
        .where({ id: repoId })
        .update({ origin: 'https://github.com/test/repo.git' });

      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const imageSlug = 'test-image-slug';
      await db('session_images').insert({
        session_id: created.id,
        image_slug: imageSlug,
        file_ext: '.png',
        media_type: 'image/png',
        alt_text: 'feature preview',
        github_url: null,
        created_at: new Date().toISOString(),
      });

      await db('sessions').where({ id: created.id }).update({
        session_path: '/tmp/wt-image-push',
        label: 'Title',
        pr_description: 'Before\n\n{{image:test-image-slug}}\nAfter',
        pr_number: 7,
      });

      vi.spyOn(sessionGitStatus, 'computeSessionGitStatus').mockResolvedValue({
        commitsToPush: 0,
        commitsSinceReview: 0,
      });
      vi.mocked(gitPush).mockClear();
      vi.mocked(upsertPR).mockClear();
      vi.mocked(getOpenPRByNumber).mockResolvedValueOnce({
        title: 'Title',
        body: 'old body',
        base: { ref: 'main' },
      });

      const sessionRow = await db('sessions').where({ id: created.id }).first();
      await app.service('sessions').push(
        { id: created.id },
        {
          provider: undefined,
          user: { id: userId1 },
          resolvedSession: sessionRow,
        }
      );

      expect(upsertPR).toHaveBeenCalledTimes(1);
      const upsertArgs = vi.mocked(upsertPR).mock.calls[0][1];
      expect(upsertArgs.body).toContain(
        '![feature preview](https://github.com/user-attachments/assets/fresh-url)'
      );
      expect(upsertArgs.body).not.toContain('{{image:');

      const row = await db('session_images').where({ image_slug: imageSlug }).first();
      expect(row.github_url).toBe('https://github.com/user-attachments/assets/fresh-url');
    });

    it('does not flush queued messages when onTurnComplete runs on an approval session', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const builderAgent = await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .first();
      await app
        .get('db')('queued_messages')
        .insert({
          session_id: created.id,
          user_id: userId1,
          kind: 'turn',
          agent_id: builderAgent.id,
          agent_sdk: builderAgent.agent_sdk,
          model: builderAgent.model,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'queued' },
          }),
          created_at: new Date().toISOString(),
        });

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'approval' });

      const flushSpy = vi.spyOn(app.service('sessions'), 'flushNextQueuedTurn');
      const turnHandler = vi.fn();
      app.service('sessions').on('turn:complete', turnHandler);

      await app.service('sessions').onTurnComplete(created.id);

      expect(flushSpy).not.toHaveBeenCalled();
      expect(turnHandler).toHaveBeenCalledTimes(1);
      const remaining = await app
        .get('db')('queued_messages')
        .where({ session_id: created.id, kind: 'turn' });
      expect(remaining).toHaveLength(1);
      flushSpy.mockRestore();
    });

    it('flushes queued approval replies and leaves ordinary queued chat when the turn ends awaiting user', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const builderAgent = await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .first();
      const queueRow = (message_json, created_at) => ({
        session_id: created.id,
        user_id: userId1,
        kind: 'turn',
        agent_id: builderAgent.id,
        agent_sdk: builderAgent.agent_sdk,
        model: builderAgent.model,
        message_json: JSON.stringify(message_json),
        created_at,
      });
      await app
        .get('db')('queued_messages')
        .insert([
          queueRow(
            { type: 'user', message: { role: 'user', content: 'queued chat' } },
            '2026-01-01T00:00:03.000Z'
          ),
          queueRow(
            {
              type: 'user',
              subtype: 'ask_user_answer',
              content: '**Pick one**: A',
              answers: [{ question: 'Pick one', value: 'A' }],
            },
            '2026-01-01T00:00:04.000Z'
          ),
          queueRow(
            {
              type: 'user',
              subtype: 'git_push_outcome',
              content: 'GitPush approval resolved.\nOutcome: pushed.',
              message: {
                role: 'user',
                content: 'GitPush approval resolved.\nOutcome: pushed.',
              },
            },
            '2026-01-01T00:00:05.000Z'
          ),
        ]);

      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'approval' });

      const flushNextSpy = vi.spyOn(app.service('sessions'), 'flushNextQueuedTurn');
      claudeHandleMessageCreated.mockClear();
      await app.service('sessions').onTurnComplete(created.id);

      expect(flushNextSpy).not.toHaveBeenCalled();
      flushNextSpy.mockRestore();

      const delivered = await db('session_messages')
        .where({ session_id: created.id, type: 'user' })
        .whereIn('subtype', ['ask_user_answer', 'git_push_outcome'])
        .orderBy('id', 'asc');
      expect(delivered).toHaveLength(2);
      expect(delivered[0].subtype).toBe('ask_user_answer');
      expect(delivered[1].subtype).toBe('git_push_outcome');
      expect(delivered[0].turn_id).toBe(delivered[1].turn_id);

      const prompt = JSON.parse(claudeHandleMessageCreated.mock.calls.at(-1)[0].message_json);
      expect(prompt.content).toContain('**Pick one**: A');
      expect(prompt.content).toContain('GitPush approval resolved.');
      expect(claudeHandleMessageCreated).toHaveBeenCalledTimes(1);

      const remaining = await app
        .get('db')('queued_messages')
        .where({ session_id: created.id, kind: 'turn' })
        .orderBy('created_at', 'asc');
      expect(remaining).toHaveLength(1);
      expect(JSON.parse(remaining[0].message_json).message.content).toBe('queued chat');
    });

    it('does not flush queued messages when onTurnComplete runs on a stopped session', async () => {
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));

      const builderAgent = await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .first();
      await app
        .get('db')('queued_messages')
        .insert({
          session_id: created.id,
          user_id: userId1,
          kind: 'turn',
          agent_id: builderAgent.id,
          agent_sdk: builderAgent.agent_sdk,
          model: builderAgent.model,
          message_json: JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'queued' },
          }),
          created_at: new Date().toISOString(),
        });

      await app
        .service('sessions')
        .patch(created.id, { status: 'stopped' }, { user: { id: userId1 } });
      await db('agents')
        .where({ session_id: created.id, is_primary: 1 })
        .update({ status: 'stopped' });

      await app.service('sessions').onTurnComplete(created.id);

      const remaining = await app
        .get('db')('queued_messages')
        .where({ session_id: created.id, kind: 'turn' });
      expect(remaining).toHaveLength(1);
    });

    it('emits a created event when a session is created', async () => {
      const createdHandler = vi.fn();
      app.service('sessions').on('created', createdHandler);

      const session = await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, initial_prompt: 'Hello world' }),
          params({ id: userId1 })
        );

      expect(createdHandler).toHaveBeenCalledTimes(1);
      const [createdResult] = createdHandler.mock.calls[0];
      expect(createdResult).toEqual(expect.objectContaining({ id: session.id }));
    });

    it('creates a first message when initial_prompt is provided', async () => {
      const createMessage = vi
        .spyOn(app.service('messages'), 'create')
        .mockResolvedValue({ id: 99 });

      await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, initial_prompt: 'Please add tests' }),
          params({ id: userId1 })
        );

      const userMsgCall = createMessage.mock.calls.find(([data]) => data.type === 'user');
      expect(userMsgCall).toBeTruthy();
      const parsed = JSON.parse(userMsgCall[0].message_json);
      expect(parsed.message.content).toBe('Please add tests');
      createMessage.mockRestore();
    });

    it('marks the first message with where the prompt came from (Slack)', async () => {
      const createMessage = vi
        .spyOn(app.service('messages'), 'create')
        .mockResolvedValue({ id: 99 });
      const meta = {
        source: 'slack',
        slack: {
          user_id: 'U1',
          user_name: 'Jan',
          text: 'add tests',
          suggestion: false,
          untagged: false,
        },
      };

      await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, initial_prompt: 'add tests\n\nSlack context …' }), {
          ...params({ id: userId1 }),
          initialMessageMeta: meta,
        });

      const parsed = JSON.parse(
        createMessage.mock.calls.find(([d]) => d.type === 'user')[0].message_json
      );
      expect(parsed).toMatchObject({ type: 'user', source: 'slack', slack: meta.slack });
      expect(parsed.message.content).toBe('add tests\n\nSlack context …');
    });

    it('leaves an ordinary first message unmarked', async () => {
      const createMessage = vi
        .spyOn(app.service('messages'), 'create')
        .mockResolvedValue({ id: 99 });
      await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, initial_prompt: 'Hello' }), params({ id: userId1 }));
      const parsed = JSON.parse(
        createMessage.mock.calls.find(([d]) => d.type === 'user')[0].message_json
      );
      expect(parsed.source).toBeUndefined();
      expect(parsed.slack).toBeUndefined();
    });

    it('does not create a first message when initial_prompt is empty', async () => {
      const createMessage = vi
        .spyOn(app.service('messages'), 'create')
        .mockResolvedValue({ id: 99 });

      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, initial_prompt: '' }), params({ id: userId1 }));

      const userMsgCall = createMessage.mock.calls.find(([data]) => data.type === 'user');
      expect(userMsgCall).toBeUndefined();
      expect(session.status).toBe('stopped');
      expect(completeText).not.toHaveBeenCalled();
      expect(session.label).toBe(`New session #${session.id}`);
      const savedRow = await db('sessions').where({ id: session.id }).first();
      expect(session.remote_branch).toBe(`task-${savedRow.short_id}`);
      createMessage.mockRestore();
    });

    it('does not generate metadata for a global session without initial_prompt', async () => {
      const session = await app
        .service('sessions')
        .create(
          { is_global: true, initial_prompt: '', ...testSessionAgentDefaults },
          params({ id: userId1 })
        );

      expect(session.is_global).toBe(true);
      expect(completeText).not.toHaveBeenCalled();
      expect(session.label).toBe(`New session #${session.id}`);
    });

    it('rejects when not authenticated', async () => {
      await expect(
        app.service('sessions').create(sessionData(), { provider: 'rest' })
      ).rejects.toThrow('Not authenticated');
    });

    it('internal create without user no longer throws a TypeError from scopeByUser', async () => {
      await expect(app.service('sessions').create(sessionData(), {})).rejects.not.toThrow(
        /Cannot read properties of undefined \(reading 'id'\)/
      );
    });

    it('create_new_branch=false keeps a loop preset label instead of the open PR title', async () => {
      getOpenPR.mockResolvedValueOnce({
        number: 42,
        html_url: 'https://github.com/test/repo/pull/42',
        title: 'Feature PR',
        base_ref: 'develop',
        draft: false,
      });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
          loop_id: 99,
          label: 'Weekly audit #2',
        }),
        { user: { id: userId1 } }
      );

      expect(session.label).toBe('Weekly audit #2');
      expect(completeText).not.toHaveBeenCalled();
    });

    it('create_new_branch=false uses the selected branch and links an open PR when present', async () => {
      getOpenPR.mockResolvedValueOnce({
        number: 42,
        html_url: 'https://github.com/test/repo/pull/42',
        title: 'Feature PR',
        base_ref: 'develop',
        draft: false,
      });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      const savedRow = await db('sessions').where({ id: session.id }).first();
      expect(createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ full_name: 'test/repo' }),
        'feature/foo',
        expect.any(String),
        expect.objectContaining({ mode: 'local' }),
        { localBranch: `feature/foo-${savedRow.short_id}`, baseBranch: 'develop' }
      );
      expect(session.local_branch).toBe(`feature/foo-${savedRow.short_id}`);
      expect(session.remote_branch).toBe('feature/foo');
      expect(session.base_branch).toBe('develop');
      expect(session.pr_number).toBe(42);
      expect(session.pr_url).toBe('https://github.com/test/repo/pull/42');
      expect(session.label).toBe('Feature PR');
      expect(completeText).not.toHaveBeenCalled();
    });

    it('create_new_branch=false does not mark PR metadata as updated when loading an open PR', async () => {
      getOpenPR.mockResolvedValueOnce({
        number: 42,
        html_url: 'https://github.com/test/repo/pull/42',
        title: 'Feature PR',
        base_ref: 'develop',
        draft: false,
      });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      const row = await db('sessions').where({ id: session.id }).first();
      expect(row.pr_number).toBe(42);
      expect(row.label).toBe('Feature PR');
      expect(row.pr_metadata_updated_at).toBeNull();
    });

    it('create_new_branch=false does not mark PR metadata as updated without an open PR', async () => {
      getOpenPR.mockResolvedValueOnce(null);

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      const row = await db('sessions').where({ id: session.id }).first();
      expect(row.label).toBe('Continuing: feature/foo');
      expect(row.pr_metadata_updated_at).toBeNull();
    });

    it('create_new_branch=false strips baguette PR markers into pr_description', async () => {
      const prBody = [
        'Reviewer notes',
        '',
        BAGUETTE_DESCRIPTION_MARKER,
        '---',
        '',
        '## Summary',
        '- Agent write-up',
        '',
        '---',
        '',
        BAGUETTE_FOOTER_MARKER,
        '',
        '_cursor / `gpt-5` · In: 0 · Out: 0 · Cache read: 0 · Cache write: 0 · Cost: $0_',
      ].join('\n');
      getOpenPR.mockResolvedValueOnce({
        number: 7,
        html_url: 'https://github.com/test/repo/pull/7',
        title: 'Feature PR',
        base_ref: 'main',
        draft: false,
        body: prBody,
      });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/foo',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      expect(session.pr_description).toBe('## Summary\n- Agent write-up');
    });

    it('create_new_branch=false uses default_branch as diff base when no open PR', async () => {
      getOpenPR.mockResolvedValueOnce(null);
      await db('repos').where({ id: repoId }).update({ default_branch: 'mainline' });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/bar',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      const savedRow = await db('sessions').where({ id: session.id }).first();
      expect(session.base_branch).toBe('mainline');
      expect(session.pr_number).toBeNull();
      expect(session.local_branch).toBe(`feature/bar-${savedRow.short_id}`);
      expect(session.remote_branch).toBe('feature/bar');
      expect(session.label).toBe('Continuing: feature/bar');
      expect(completeText).not.toHaveBeenCalled();
      expect(createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ full_name: 'test/repo' }),
        'feature/bar',
        expect.any(String),
        expect.objectContaining({ mode: 'local' }),
        { localBranch: `feature/bar-${savedRow.short_id}`, baseBranch: 'mainline' }
      );
    });

    it('persists a system prompt message before the first user message', async () => {
      const createMessage = vi
        .spyOn(app.service('messages'), 'create')
        .mockResolvedValue({ id: 99 });

      await app
        .service('sessions')
        .create(
          sessionData({ repo_id: repoId, initial_prompt: 'Fix the bug' }),
          params({ id: userId1 })
        );

      expect(buildSystemPromptAppend).toHaveBeenCalledTimes(1);
      const promptCall = createMessage.mock.calls.find(
        ([data]) => data.type === 'system' && data.subtype === 'prompt'
      );
      expect(promptCall).toBeTruthy();
      const parsed = JSON.parse(promptCall[0].message_json);
      expect(parsed.content).toBe('mocked builder system prompt');

      const promptIdx = createMessage.mock.calls.indexOf(promptCall);
      const userMsgIdx = createMessage.mock.calls.findIndex(([data]) => data.type === 'user');
      expect(promptIdx).toBeLessThan(userMsgIdx);
      createMessage.mockRestore();
    });

    it('creates a global session in the repos folder without a worktree clone', async () => {
      const session = await app
        .service('sessions')
        .create(
          { is_global: true, initial_prompt: 'Look across all repos', ...testSessionAgentDefaults },
          params({ id: userId1 })
        );

      expect(session.is_global).toBe(true);
      expect(session.codeserver_url).toBeNull();
      expect(session.session_path).toBe('repos');
      expect(session.repo_id).toBeNull();
      expect(session.auto_push).toBeFalsy();
      expect(createWorktree).not.toHaveBeenCalled();
      expect(completeText).toHaveBeenCalled();
    });

    it('forces auto_push off for local repositories', async () => {
      await db('repos').insert({ full_name: 'local-app', repo_path: '/tmp/local-app' });
      const session = await app.service('sessions').create(
        sessionData({
          repo_full_name: 'local-app',
          auto_push: true,
        }),
        params({ id: userId1 })
      );

      expect(session.auto_push).toBeFalsy();
    });

    it('rejects enabling auto_push on patch for local repository sessions', async () => {
      await db('repos').insert({ full_name: 'local-patch', repo_path: '/tmp/local-patch' });
      const created = await app
        .service('sessions')
        .create(sessionData({ repo_full_name: 'local-patch' }), params({ id: userId1 }));

      const patched = await app
        .service('sessions')
        .patch(created.id, { auto_push: true }, params({ id: userId1 }));

      expect(patched.auto_push).toBeFalsy();
    });

    it('uses a title given up front instead of asking the model to invent one', async () => {
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId, branch_name: 'fix-login' }), {
          ...params({ id: userId1 }),
          initialLabel: 'Fix the login test',
        });

      expect(completeText).not.toHaveBeenCalled();
      expect(session.label).toBe('Fix the login test');
    });

    it('does the same for a global session', async () => {
      const session = await app
        .service('sessions')
        .create(
          { is_global: true, initial_prompt: 'Look across repos', ...testSessionAgentDefaults },
          { ...params({ id: userId1 }), initialLabel: 'Look across repos' }
        );

      expect(completeText).not.toHaveBeenCalled();
      expect(session.label).toBe('Look across repos');
    });

    it('still generates the title when none is given', async () => {
      const session = await app
        .service('sessions')
        .create(sessionData({ repo_id: repoId }), params({ id: userId1 }));
      expect(completeText).toHaveBeenCalled();
      expect(session.label).toBe('Test task');
    });

    it('passes the session so metadata generation uses its selected model', async () => {
      await app
        .service('sessions')
        .create(
          sessionData({ model: 'claude-opus-5', initial_prompt: 'Fix the bug' }),
          params({ id: userId1 })
        );

      expect(completeText).toHaveBeenCalled();
      const [prompt, opts] = completeText.mock.calls[0];
      expect(prompt).toContain('Fix the bug');
      expect(opts.model).toBe('claude-opus-5');
    });

    it('generates label and branch with the utility model when configured', async () => {
      const { insertTestAgentConfig } = await import('../../test-utils/agent-configs.js');
      const utilityConfigId = await insertTestAgentConfig(db, userId1, { apiKey: 'sk-ant' });
      await db('users')
        .where({ id: userId1 })
        .update({
          utility_default_config_id: utilityConfigId,
          utility_default_model: JSON.stringify({
            model: 'utility-haiku',
            model_params: null,
          }),
        });
      completeText.mockResolvedValueOnce('Utility label.');

      const session = await app
        .service('sessions')
        .create(
          sessionData({ model: 'claude-opus-5', initial_prompt: 'Fix the bug' }),
          params({ id: userId1 })
        );

      expect(completeText).toHaveBeenCalled();
      const [, opts] = completeText.mock.calls[0];
      // The utility pick replaces the session row: builder model/params must not leak through.
      const saved = await db('sessions').where({ id: session.id }).first();
      expect(opts).toEqual({
        userId: userId1,
        agentConfigId: utilityConfigId,
        model: 'utility-haiku',
        modelParams: null,
      });
      // The label is derived from the raw completion; the branch is kebab-cased from it.
      expect(saved.label).toBe('Utility label');
      expect(saved.remote_branch).toBe(`utility-label-${saved.short_id}`);
    });

    it('uses the session model for metadata when no utility default is set', async () => {
      const session = await app
        .service('sessions')
        .create(
          sessionData({ model: 'claude-opus-5', initial_prompt: 'Fix the bug' }),
          params({ id: userId1 })
        );

      const [, opts] = completeText.mock.calls[0];
      expect(opts.model).toBe('claude-opus-5');
      expect(session.label).toBe('Test task');
      const saved = await db('sessions').where({ id: session.id }).first();
      expect(saved.remote_branch).toBe(`test-task-${saved.short_id}`);
    });

    it('create_new_branch=false allows a second session on a branch already in use', async () => {
      await db('sessions').where({ id: sessId1 }).update({
        local_branch: 'feature/taken-a1b2c3',
        remote_branch: 'feature/taken',
        session_path: '/tmp/wt-taken',
      });

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/taken',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );

      const savedRow = await db('sessions').where({ id: session.id }).first();
      expect(session.local_branch).toBe(`feature/taken-${savedRow.short_id}`);
      expect(session.remote_branch).toBe('feature/taken');
      expect(session.local_branch).not.toBe('feature/taken-a1b2c3');
      expect(createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ full_name: 'test/repo' }),
        'feature/taken',
        savedRow.short_id,
        expect.objectContaining({ mode: 'local' }),
        expect.objectContaining({ localBranch: session.local_branch })
      );
    });

    it('create_new_branch=false allows retrying a branch after a failed setup', async () => {
      createWorktree.mockRejectedValueOnce(new Error('disk full'));

      await expect(
        app.service('sessions').create(
          sessionData({
            repo_id: repoId,
            base_branch: 'feature/retry',
            create_new_branch: false,
          }),
          params({ id: userId1 })
        )
      ).rejects.toThrow(/disk full/);

      const failed = await db('sessions').where({ remote_branch: 'feature/retry' }).first();
      expect(failed.status).toBe('failed');
      expect(failed.session_path).toBeFalsy();
      expect(removeWorktree).toHaveBeenCalled();

      const session = await app.service('sessions').create(
        sessionData({
          repo_id: repoId,
          base_branch: 'feature/retry',
          create_new_branch: false,
        }),
        params({ id: userId1 })
      );
      expect(session.remote_branch).toBe('feature/retry');
      const savedRow = await db('sessions').where({ id: session.id }).first();
      expect(session.local_branch).toBe(`feature/retry-${savedRow.short_id}`);
      expect(session.status).not.toBe('failed');
    });

    it('returns the session before the worktree exists when syncProvision is false', async () => {
      let resolveWorktree;
      const worktreeReady = new Promise((resolve) => {
        resolveWorktree = () => resolve({ worktreePath: '/tmp/test-worktree' });
      });
      createWorktree.mockImplementationOnce(() => worktreeReady);

      try {
        const session = await app
          .service('sessions')
          .create(sessionData({ repo_id: repoId, initial_prompt: '' }), {
            ...params({ id: userId1 }),
            syncProvision: false,
          });

        expect(session.status).toBe('provisioning');
        expect(session.session_path).toBeFalsy();

        resolveWorktree();
        await app.service('sessions')._awaitProvisioning(session.id);

        const row = await db('sessions').where({ id: session.id }).first();
        expect(row.session_path).toBeTruthy();
        expect(row.status).toBe('stopped');
      } finally {
        resolveWorktree?.();
      }
    });

    it('archives while worktree setup is still in progress', async () => {
      let resolveWorktree;
      const worktreeReady = new Promise((resolve) => {
        resolveWorktree = () => resolve({ worktreePath: '/tmp/test-worktree' });
      });
      createWorktree.mockImplementationOnce(() => worktreeReady);

      let session;
      try {
        session = await app.service('sessions').create(sessionData({ repo_id: repoId }), {
          ...params({ id: userId1 }),
          syncProvision: false,
        });

        await app.service('sessions').archive(session.id, params({ id: userId1 }));

        const row = await db('sessions').where({ id: session.id }).first();
        expect(row.archived_at).toBeTruthy();
        expect(row.status).toBe('archived');
        expect(removeWorktree).toHaveBeenCalled();
      } finally {
        resolveWorktree?.();
        if (session) await app.service('sessions')._awaitProvisioning(session.id);
      }
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. restartInterruptedSessions — recovery of sessions cut short by a reboot
// ─────────────────────────────────────────────────────────────────────────────

describe('Sessions service - restartInterruptedSessions', () => {
  const db = createTestDb();

  let app;
  let userId;
  let repoId;

  const seedSession = (overrides = {}) =>
    insertTestSession(db, {
      user_id: userId,
      repo_id: repoId,
      repo_full_name: 'test/repo',
      base_branch: 'main',
      initial_prompt: 'Interrupted task',
      short_id: Math.random().toString(16).slice(2, 10),
      status: 'running',
      ...overrides,
    });

  const messagesFor = (sessionId) =>
    db('session_messages').where({ session_id: sessionId }).orderBy('id', 'asc');

  const statusTextsFor = async (sessionId) =>
    (await messagesFor(sessionId))
      .filter((m) => m.type === 'system' && m.subtype === 'status')
      .map((m) => JSON.parse(m.message_json).status);

  // messages.create notifies the agent about every message it persists; the real agent services
  // ignore anything that is not a user message, so assert on those only.
  const userDispatches = (mock) => mock.mock.calls.filter(([message]) => message.type === 'user');

  /** Insert a non-primary agent (extra builder or subagent) mid-turn in a session. */
  const insertChild = async (sessId, overrides = {}) => {
    const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
    const [id] = await db('agents').insert({
      session_id: sessId,
      ref: overrides.ref ?? 2,
      name: overrides.name ?? 'Helper',
      agent_type: overrides.agent_type ?? 'subagent',
      is_primary: 0,
      status: overrides.status ?? 'running',
      agent_config_id: primary.agent_config_id,
      agent_sdk: 'claude',
      model: 'sonnet',
      current_turn_id: 0,
      parent_agent_id: primary.id,
      claude_session_id: overrides.claude_session_id ?? null,
    });
    return id;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    claudeHandleMessageCreated.mockResolvedValue(undefined);
    cursorHandleMessageCreated.mockResolvedValue(undefined);
    loadBaguetteConfig.mockResolvedValue(null);

    await db('users').insert({ github_id: 2001, username: 'alice', status: 'approved' });
    userId = (await db('users').where({ username: 'alice' }).first()).id;
    await db('repos').insert({ full_name: 'test/repo', repo_path: '/tmp/repo' });
    repoId = (await db('repos').where({ full_name: 'test/repo' }).first()).id;

    app = makeApp(db);
    app.service('messages').removeAllListeners('created');
    await app.setup();
  });

  it('resumes a running Claude session that has a stored transcript', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 1,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect(await statusTextsFor(sessId)).toEqual(['Server restarted — resuming session']);
    expect(resumeInterruptedReviews).toHaveBeenCalled();

    // The nudge reaches the agent as a collapsible Baguette message, not as a user message.
    const dispatched = userDispatches(claudeHandleMessageCreated);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0][0].session_id).toBe(sessId);
    const parsed = JSON.parse(dispatched[0][0].message_json);
    expect(parsed.source).toBe('baguette');
    expect(parsed.content).toMatch(/interrupted your previous turn/);
  });

  it('routes a Cursor session to the cursor agent', async () => {
    const sessId = await seedSession({ agent_sdk: 'cursor', cursor_agent_id: 'cur-1' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 1,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    const dispatched = userDispatches(cursorHandleMessageCreated);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0][0].session_id).toBe(sessId);
    expect(userDispatches(claudeHandleMessageCreated)).toHaveLength(0);
  });

  it('stops a session with no transcript to resume from and offers a Continue button', async () => {
    const sessId = await seedSession({ claude_session_id: null });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect((await db('sessions').where({ id: sessId }).first()).status).toBe('stopped');
    expect(userDispatches(claudeHandleMessageCreated)).toHaveLength(0);

    // The primary's stale in-turn status is cleared too — a leftover `running` agent would
    // make tied-session loops skip forever and block queued-message dispatch.
    const builder = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
    expect(builder.status).toBe('stopped');
    expect(builder.active_turn_id).toBeNull();

    const [status] = await messagesFor(sessId);
    const parsed = JSON.parse(status.message_json);
    expect(parsed.status).toBe('Server restarted — session was stopped');
    expect(parsed.can_continue).toBe(true);
  });

  it('marks a Cursor session with no stored agent as stopped', async () => {
    await seedSession({ agent_sdk: 'cursor', cursor_agent_id: null, claude_session_id: 'ignored' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect(userDispatches(cursorHandleMessageCreated)).toHaveLength(0);
  });

  it('falls back to stopped when the agent fails to resume', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc' });
    claudeHandleMessageCreated.mockImplementation(async (message) => {
      if (message.type === 'user') throw new Error('worktree is gone');
    });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect((await db('sessions').where({ id: sessId }).first()).status).toBe('stopped');
    expect(await statusTextsFor(sessId)).toEqual([
      'Server restarted — resuming session',
      'Server restarted — could not resume session (worktree is gone)',
    ]);
    const builder = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
    expect(builder.status).toBe('stopped');
    expect(builder.active_turn_id).toBeNull();
  });

  it('leaves sessions waiting on user approval alone on restart', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc' });
    await db('agents').where({ session_id: sessId, is_primary: 1 }).update({ status: 'approval' });

    expect(await app.service('sessions').restartInterruptedSessions()).toEqual({
      restarted: 0,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect((await db('agents').where({ session_id: sessId, is_primary: 1 }).first()).status).toBe(
      'approval'
    );
    expect(await messagesFor(sessId)).toHaveLength(0);
    expect(claudeHandleMessageCreated).not.toHaveBeenCalled();
  });

  it('leaves settled and archived sessions alone', async () => {
    await seedSession({ status: 'completed', claude_session_id: 'claude-done' });
    await seedSession({ status: 'stopped', claude_session_id: 'claude-stopped' });
    await seedSession({
      status: 'running',
      claude_session_id: 'claude-archived',
      archived_at: new Date().toISOString(),
    });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect(claudeHandleMessageCreated).not.toHaveBeenCalled();
    expect(await db('session_messages')).toHaveLength(0);
  });

  it('marks sessions still provisioning as failed and wipes any partial worktree', async () => {
    const sessId = await seedSession({ status: 'provisioning', session_path: null });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect((await db('sessions').where({ id: sessId }).first()).status).toBe('failed');
    expect(removeWorktree).toHaveBeenCalled();
  });

  it('finishes sessions left in archiving and sets archived_at', async () => {
    const sessId = await seedSession({ status: 'archiving', session_path: '/tmp/wt' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    const row = await db('sessions').where({ id: sessId }).first();
    expect(row.archived_at).toBeTruthy();
    expect(row.status).toBe('archived');
    expect(removeWorktree).toHaveBeenCalled();
  });

  it('repairs status when archived_at is set but status is still archiving', async () => {
    const sessId = await seedSession({
      status: 'archiving',
      archived_at: new Date().toISOString(),
      session_path: null,
    });

    await app.service('sessions').restartInterruptedSessions();

    const row = await db('sessions').where({ id: sessId }).first();
    expect(row.status).toBe('archived');
    expect(removeWorktree).not.toHaveBeenCalled();
  });

  it('keeps going when one session cannot be recovered at all', async () => {
    const failing = await seedSession({ claude_session_id: 'claude-1' });
    const healthy = await seedSession({ claude_session_id: 'claude-2' });
    claudeHandleMessageCreated.mockImplementation(async (message) => {
      if (message.session_id === failing) throw new Error('boom');
    });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 1,
      stopped: 1,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect((await db('sessions').where({ id: healthy }).first()).status).toBe('running');
  });

  it('resumes an interrupted subagent and reports it in the primary restart prompt', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc', session_path: '/tmp/wt' });
    const primary = await db('agents').where({ session_id: sessId, is_primary: 1 }).first();
    const childId = await insertChild(sessId, { claude_session_id: 'child-claude-1' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 1,
      stopped: 0,
      failed: 0,
      childrenRestarted: 1,
      childrenStopped: 0,
    });
    expect((await db('agents').where({ id: childId }).first()).status).toBe('running');

    const dispatched = userDispatches(claudeHandleMessageCreated);
    expect(dispatched).toHaveLength(2);
    const primaryPrompt = JSON.parse(
      dispatched.find(([m]) => m.agent_id === primary.id)[0].message_json
    );
    expect(primaryPrompt.content).toContain('#2 "Helper"');
    expect(primaryPrompt.content).toMatch(/will be resumed automatically/);
    const childPrompt = JSON.parse(
      dispatched.find(([m]) => m.agent_id === childId)[0].message_json
    );
    expect(childPrompt.content).toMatch(/interrupted your previous turn/);
  });

  it('marks a non-resumable subagent stopped and says so in the restart prompt', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc' });
    await insertChild(sessId, { name: 'Flaky' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 1,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 1,
    });

    const dispatched = userDispatches(claudeHandleMessageCreated);
    expect(dispatched).toHaveLength(1); // primary only — the child has no transcript to resume
    const primaryPrompt = JSON.parse(dispatched[0][0].message_json);
    expect(primaryPrompt.content).toMatch(/could not be resumed and was stopped/);
    const child = await db('agents').where({ session_id: sessId, is_primary: 0 }).first();
    expect(child.status).toBe('stopped');
  });

  it('omits the subagent section when the session has no interrupted children', async () => {
    await seedSession({ claude_session_id: 'claude-abc' });

    await app.service('sessions').restartInterruptedSessions();

    const dispatched = userDispatches(claudeHandleMessageCreated);
    expect(dispatched).toHaveLength(1);
    const primaryPrompt = JSON.parse(dispatched[0][0].message_json);
    expect(primaryPrompt.content).not.toMatch(/Other agents in this session/);
  });

  it('resumes children even when the primary had nothing to resume', async () => {
    const sessId = await seedSession({ claude_session_id: null, session_path: '/tmp/wt' });
    await insertChild(sessId, { claude_session_id: 'child-claude-1' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 1,
      failed: 0,
      childrenRestarted: 1,
      childrenStopped: 0,
    });
    expect((await db('sessions').where({ id: sessId }).first()).status).toBe('stopped');
    // Only the child is dispatched; the primary fell back to the stopped path.
    expect(userDispatches(claudeHandleMessageCreated)).toHaveLength(1);
  });

  it('stops children of archived sessions instead of resuming them', async () => {
    const sessId = await seedSession({
      claude_session_id: 'claude-abc',
      archived_at: new Date().toISOString(),
    });
    await insertChild(sessId, { claude_session_id: 'child-claude-1' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 1,
    });
    expect(claudeHandleMessageCreated).not.toHaveBeenCalled();
    const child = await db('agents').where({ session_id: sessId, is_primary: 0 }).first();
    expect(child.status).toBe('stopped');
  });

  it('leaves an approval-waiting subagent alone on restart', async () => {
    const sessId = await seedSession({ claude_session_id: 'claude-abc', session_path: '/tmp/wt' });
    await db('agents').where({ session_id: sessId, is_primary: 1 }).update({ status: 'approval' });
    await insertChild(sessId, { claude_session_id: 'child-claude-1', status: 'approval' });

    const result = await app.service('sessions').restartInterruptedSessions();

    expect(result).toEqual({
      restarted: 0,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    });
    expect(claudeHandleMessageCreated).not.toHaveBeenCalled();
    const child = await db('agents').where({ session_id: sessId, is_primary: 0 }).first();
    expect(child.status).toBe('approval');
  });
});
