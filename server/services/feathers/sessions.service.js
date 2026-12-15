import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import { NotFound, BadRequest, Forbidden } from 'feathers/errors';
import { applyCreateSessionApproval } from '../create-session-approval.js';
import { applyRequestMcpServerApproval } from '../request-mcp-server-approval.js';
import { KnexService } from '@feathersjs/knex';
import { slackUserHandle, resolveSlackUsernames } from '../slack/slack-users.js';
import { allowedSlackIds, setAllowedSlackIds, slackIdOf } from '../slack/slack-sessions.js';
import { syncTelegramTopicClosedState, syncTelegramTopicTitle } from '../telegram-turn-fallback.js';
const execFileAsync = promisify(execFile);
import {
  loadBaguetteConfig,
  readBaguetteConfigRaw,
  getAvailableCommands,
  resolveSessionChatRecipes,
  getScriptBlock,
  resolveConfigSessionBlock,
  BaguetteConfigError,
  resolveServicesConfig,
} from '../baguette-config.js';
import {
  removeWorktree,
  gitDiff,
  gitShowCommitDiff,
  gitDiffNumstat,
  gitShowCommitNumstat,
  gitLocalAndRemoteSha,
  gitLogSinceBase,
  gitFetch,
  gitCommitsToPush,
  gitPush,
  gitPull,
  gitMergeSessionIntoBase,
  mergePR,
  markPRReady,
  markPRDraft,
  closePR,
  upsertPR,
  createWorktree,
  configureWorktreeGitIdentity,
  uniqueLocalBranch,
  trySetBranchUpstream,
  getOpenPRByNumber,
  getOpenPR,
  getPRStatus,
  splitPrBody,
  buildPrBody,
  buildSessionFooter,
  withDescriptionLink,
  resolveRestoreWorktreeBranches,
} from '../github.js';
import { removeSlackFileDirs, slackFilesDir, slackSessionFilesDir } from '../slack/slack-files.js';
import { trimSessionMessagesForArchive } from '../session-archive.js';
import { persistGitPushApprovalOutcome } from '../git-push-approval-persistence.js';
import { resolveMcpActionApproval } from '../session-action-approval.js';
import * as sessionPushWorktree from '../session-push-worktree.js';
import { loadSessionFooterUsageLines } from '../pr-footer-usage.js';
import logger from '../../logger.js';
import { requireUser, scopeByUser } from './hooks.js';
import { parseMcpServersMap } from '../mcp-server-config.js';
import { sessionMcpServersColumn } from '../mcp-server-snapshot.js';
import {
  attachOwners,
  attachViewerLastViewed,
  handleSessionLastViewedPatch,
  scopeByOwnerOrShared,
  stampWasShared,
  takeListScope,
} from './shared-access.js';
import {
  DEFAULT_PAGINATE,
  DATA_DIR,
  resolveRepoPath,
  resolveDataDirRelativePath,
} from '../../config.js';
import {
  agentServicePathForSession,
  getAgentServiceForAgent,
  getAgentServiceForSession,
} from '../agent-session-routing.js';
import { getUtilityModelService } from '../utility-model.js';
import { completeSessionMetadata } from '../session-metadata.js';
import { assertAgentConfigOnCreate, loadOwnedAgentConfig } from '../agent-config-resolver.js';
import { isGlobalSession } from '../../../shared/session-scope.js';
import { isTerminalPrStatus } from '../../../shared/pr-status.js';
import { LIST_SCOPE_SHARED, normalizeListScope } from '../../../shared/session-sharing.js';
import {
  removeIntegrationSessionWorkspace,
  syncIntegrationSessionWorkspace,
} from '../integration-workspace.js';
import { gitAuthFromRepo, isLocalRepo } from '../../../shared/repo-origin.js';
import {
  findSessionImagePlaceholders,
  hasSessionImagePlaceholders,
  interpolateSessionImagePlaceholders,
} from '../../../shared/session-images.js';
import { deleteAllSessionImagesForArchive, groomSessionImages } from './session-images.service.js';
import { deleteAllSessionFilesForArchive } from './session-files.service.js';
import { stringifyModelParamsForStorage } from '../../../shared/agent-session-defaults.js';
import { teardownSubagentWorktreesForSessionArchive } from '../subagent-worktree.js';
import {
  computeSessionGitStatus,
  sessionNeedsPrMetadataSync,
  touchPrMetadataUpdatedAtOnPatch,
} from '../session-git-status.js';
import { isBuilderAgentAwaitingUser } from '../agent-awaiting-user.js';
import {
  builderChatActiveKey,
  getPrimaryBuilderAgent,
  listAgentsForSession,
  listAgentCostsForSession,
  getReviewerAgent,
  insertPrimaryBuilderAgent,
  ensureReviewerAgentRow,
} from '../agents-db.js';
import { patchAgentInternal } from './agents.service.js';
import { notifyAgentStopped, setAgentTurnTerminal } from '../agent-turn-patch.js';
import { getReviewAgentTurn } from '../review-agent-turn.js';
import { getSdkPlugin, listSdkPlugins, storedSessionIdColumns } from '../../agent-sdks/registry.js';
import {
  getPreviewServiceDefinitions,
  getSessionPreviewUrl,
  previewTaskLookupKey,
  resolvePreviewServiceConfig,
} from '../preview-services.js';
import { isPortListening } from '../port-utils.js';
import path from 'path';
import {
  buildTaskEnv,
  getInterpolateOptsForSession,
  interpolateTaskCommand,
  interpolateTaskConfigValue,
} from '../session-env.js';
import { getGithubToken } from '../agent-settings.js';
import { resolveSessionPrStatus, storedPrStatusSkipsGithubRefresh } from '../session-pr-status.js';
import { buildSystemPromptAppend } from '../session-prompt.js';
import {
  applyUserDefaultAutoLoadSkillsOnCreate,
  parseAutoLoadSkillLabels,
  serializeAutoLoadSkillLabels,
} from '../skill-resolution.js';
import { getAgentById } from '../agents-db.js';
import {
  usageLimitFieldsError,
  applyUserDefaultUsageLimitsOnCreate,
  USAGE_LIMIT_RESUME_PROMPT,
  computeResumeAtMs,
  MAX_UNKNOWN_RESET_RETRIES,
  usageLimitStatusText,
  allowsOverage,
  blockingLimitWindow,
  nearlyFull,
} from '../../lib/usage-limit.js';
import { getCachedSubscriptionLimits } from '../../lib/subscription-limits.js';
import { normalizeUsageAgentType } from '../../../shared/usage-agent-type.js';
import { getCodeserverUrl } from '../codeserver-handler.js';
import { removeSessionDockerResources } from '../docker-session.js';
import { resolveSessionDiffResponse } from '../session-diff.js';
import {
  buildLoopUserMessageJson,
  loopUserRowSubtypeFromMessageJson,
} from '../../../shared/loop-user-message.js';
import {
  buildAskUserAnswerMessageJson,
  buildPlanProceedMessageJson,
  buildUserTurnMessageJson,
  sessionMessageIdentity,
} from './message-create-fields.js';
import {
  isApprovalResponseMessage,
  isApprovalResponseMessageJson,
} from '../../../shared/turn-model.js';
import { extractUserTextFromUserPayload } from '../../../shared/user-message-content.js';
import { hooks as schemaHooks } from '@feathersjs/schema';
import { createDefaultBuilderMessageDataValidator } from './schemas/create-default-builder-message.schema.js';
import { normalizeCreateDefaultBuilderMessageData } from './hooks/normalize-create-default-builder-message.js';
import {
  queryFlagDisabled,
  queryFlagEnabled,
  SESSION_LIST_QUERY_FLAGS,
} from '../../../shared/session-list-query.js';
import { DEBOUNCE_DELAY_MS } from '../session-activity.js';
import { messageCountsAsSessionActivity } from '../../../shared/session-activity-message.js';

/**
 * Sent to an agent whose turn was cut short by a server restart. The transcript is resumed, but
 * the last turn may have stopped anywhere — mid tool call, mid edit — so the agent is asked to
 * re-check the working tree rather than trust what it remembers writing.
 */
const RESTART_PROMPT =
  'The Baguette server restarted and interrupted your previous turn before it finished. ' +
  'Check the current state of the working tree (any edit or command you had started may or may ' +
  'not have completed), then continue the task from where you left off.';

const PROVISIONING_STATUS = 'provisioning';
const ARCHIVING_STATUS = 'archiving';
const ARCHIVED_STATUS = 'archived';

/**
 * Sessions service (table: sessions). All methods restricted to params.user's sessions.
 */
export class SessionsService extends KnexService {
  constructor(options) {
    super(options);
    /** @type {Record<number, number>} When `onActivity` last ran per session (ms since epoch). */
    this._sessionActivityLastBumpMs = Object.create(null);
    /** Consecutive limit hits with no reset time per session id (see `onUsageLimit`). */
    this.usageLimitRetries = new Map();
    /**
     * Per `continue` session: whether the plan was seen under its limit (`sawBelow`) and
     * whether the crossing was already announced (`notified`). See `noteOverageCrossing`.
     */
    this.overageCrossings = new Map();
  }

  setup(app) {
    this.app = app;
    /** @type {Map<number, Promise<unknown>>} */
    this._provisioningBySessionId = new Map();
    /** Session ids whose in-flight provisioning should not finalize (user is archiving). */
    this._provisioningAbortSessionIds = new Set();
    /** Session ids currently in `archive()` — a second archive is rejected. */
    this._archivePendingSessionIds = new Set();
  }

  /** Wire `messages` create events → `last_activity_at` (call after all services register). */
  registerActivityMessageListeners(app) {
    if (this._sessionActivityListenersRegistered) return;
    this._sessionActivityListenersRegistered = true;
    this.app = app;
    const onCreated = (data) => this._bumpLastActivityOnMessageCreated(data);
    app.service('messages').on('created', onCreated);
  }

  _bumpLastActivityOnMessageCreated(message) {
    const sessionId = message?.session_id;
    if (!sessionId) return;
    if (!messageCountsAsSessionActivity(message)) return;
    const lastBumpMs = this._sessionActivityLastBumpMs[sessionId];
    if (lastBumpMs != null && Date.now() - lastBumpMs < DEBOUNCE_DELAY_MS) return;
    this._sessionActivityLastBumpMs[sessionId] = Date.now();
    void this.onActivity(sessionId).catch((err) => {
      logger.warn({ sessionId, err: err.message }, 'Failed to bump session last_activity_at');
    });
  }

  /** Updates `last_activity_at` for a non-archived session (throttled via message create listeners). */
  async onActivity(sessionOrId) {
    const db = this.app.get('db');
    const session =
      typeof sessionOrId === 'object' && sessionOrId !== null
        ? sessionOrId
        : await db('sessions').where({ id: sessionOrId }).first();
    if (!session?.id) return;
    if (
      session.archived_at ||
      session.status === ARCHIVING_STATUS ||
      session.status === ARCHIVED_STATUS
    )
      return;
    const last_activity_at = new Date().toISOString();
    await this.patch(
      session.id,
      { last_activity_at },
      { provider: undefined, user: { id: session.user_id } }
    );
  }

  _trackProvisioning(sessionId, promise) {
    this._provisioningBySessionId.set(sessionId, promise);
    promise.finally(() => {
      if (this._provisioningBySessionId.get(sessionId) === promise) {
        this._provisioningBySessionId.delete(sessionId);
      }
      // The provisioning-abort registration must live exactly as long as the job:
      // archive/stop add it to cancel in-flight setup, and the settled job clears it.
      this._provisioningAbortSessionIds.delete(sessionId);
    });
  }

  async _awaitProvisioning(sessionId) {
    const pending = this._provisioningBySessionId.get(sessionId);
    if (pending) await pending.catch(() => {});
  }

  async _getSessionRow(id, params) {
    const query = this.options.Model('sessions').where({ id });
    if (params?.provider) {
      query.where({ user_id: params?.user?.id });
    }
    return query.first();
  }

  /**
   * Recover sessions that were mid-turn when the server last stopped.
   *
   * A session left in `running` has no agent process behind it after a reboot, so it
   * would otherwise sit there forever. Sessions in `approval` are waiting on the user and are
   * left unchanged. Sessions whose agent conversation can be resumed
   * (stored SDK session id on the agent row) are restarted by injecting a follow-up user message
   * that tells the agent to pick up where it left off; the rest fall back to being marked stopped.
   * Reviewer agents left in `running` are resumed the same way when a SDK session id is stored on the agent row.
   * Non-primary builders and subagents left mid-turn are captured before any resume: the
   * primary's restart prompt reports them, then resumable ones are restarted the same way
   * (after the primaries) and the rest are marked stopped.
   *
   * Call this after `app.setup()` — restarting reaches into the agent services, which need their
   * own `setup()` to have run first.
   */
  async restartInterruptedSessions() {
    const db = this.app.get('db');
    const counts = {
      restarted: 0,
      stopped: 0,
      failed: 0,
      childrenRestarted: 0,
      childrenStopped: 0,
    };
    await this._abandonUnfinishedProvisioning(counts);
    await this._completeInterruptedArchives(counts);
    await this._repairArchivedSessionStatus();
    // Capture interrupted children before anything is resumed: the snapshot drives both
    // the primary's restart prompt and the settle pass, and keeps children spawned by
    // resumed primaries out of scope.
    const staleChildren = await this._listStaleChildAgents();
    let interrupted;
    try {
      interrupted = await db('sessions')
        .join('agents', 'agents.session_id', 'sessions.id')
        .where('agents.is_primary', 1)
        .where('agents.status', 'running')
        .whereNull('sessions.archived_at')
        .select('sessions.id', 'sessions.user_id', 'agents.id as builder_agent_id');
    } catch (err) {
      logger.error(err, 'Failed to load interrupted sessions on startup');
      interrupted = [];
    }

    // Sequential: each restart spawns an agent process, so a burst of them on boot would
    // compete for CPU and API rate limits.
    for (const session of interrupted) {
      try {
        if (await this._restartInterruptedSession(session, { staleChildren })) counts.restarted++;
        else {
          // Not resumable — also clear the primary's stale `running` status so tied-session
          // loops and queued messages are not blocked by a turn that no process is running.
          await this._forceStopPrimaryBuilder(session.id, session.user_id);
          counts.stopped++;
        }
      } catch (err) {
        // Recovery is best-effort per session — one bad session must not strand the others.
        counts.failed++;
        logger.error({ err, sessionId: session.id }, 'Failed to recover interrupted session');
        await this.app
          .service('sessions')
          .patch(session.id, { status: 'stopped' }, { user: { id: session.user_id } })
          .catch(() => {});
        await this._forceStopPrimaryBuilder(session.id, session.user_id).catch(() => {});
      }
    }
    await this._settleStaleChildAgents(staleChildren, counts);
    if (interrupted.length > 0 || staleChildren.length > 0) {
      logger.info(counts, 'Recovered interrupted session(s) on startup');
    }

    await this._resumeInterruptedReviews();

    return counts;
  }

  /**
   * Restart a single interrupted session. Returns true if it was resumed, false if it was
   * only marked stopped (nothing to resume from).
   */
  async _restartInterruptedSession(partial, { staleChildren = [] } = {}) {
    const session = await this.app.get('db')('sessions').where({ id: partial.id }).first();
    if (!session) return false;
    const userParams = { user: { id: session.user_id } };
    const builder = await getPrimaryBuilderAgent(this.app.get('db'), session.id);
    if (!builder) return false;
    const agentServicePath = await agentServicePathForSession(this.app, session);
    const resumable = await this.app
      .service(agentServicePath)
      .isInterruptedSessionResumable(session, { agent: builder });

    if (!resumable) {
      // Nothing was ever persisted on the agent side, so there is no transcript to pick up —
      // the user has to re-send.
      await this._stopInterruptedSession(session.id, userParams, 'session was stopped');
      return false;
    }

    const restartPrompt =
      RESTART_PROMPT +
      (await this._childRestartNote(
        session,
        staleChildren.filter((child) => child.session_id === session.id)
      ));

    await this._postStatusMessage(session.id, userParams, 'Server restarted — resuming session');
    try {
      const created = await this.app.service('messages').create(
        {
          session_id: session.id,
          type: 'user',
          subtype: 'baguette',
          message_json: JSON.stringify({
            type: 'user',
            source: 'baguette',
            message: { role: 'user', content: restartPrompt },
            title: 'Server restarted',
          }),
          ...sessionMessageIdentity(builder),
        },
        { ...userParams, _skipAgentDispatch: true }
      );
      const resumeAgent = await getAgentServiceForSession(this.app, session, {
        agentId: builder.id,
      });
      if (resumeAgent?.handleMessageCreated) {
        await resumeAgent.handleMessageCreated(created);
      }
    } catch (err) {
      // The dispatch above flips the session back to `running`; leaving it there would show a
      // live session with no agent behind it, so fall back to the stopped path.
      logger.error({ err, sessionId: session.id }, 'Failed to resume interrupted session');
      await this._stopInterruptedSession(
        session.id,
        userParams,
        `could not resume session (${err.message})`
      );
      return false;
    }
    return true;
  }

  /**
   * Provisioning lives in-memory. After a reboot those jobs are gone, so a `provisioning`
   * row would sit forever with a half-created worktree. Mark them failed and wipe anything
   * that did land on disk.
   */
  async _abandonUnfinishedProvisioning(counts) {
    const db = this.app.get('db');
    let stuck;
    try {
      stuck = await db('sessions')
        .where({ status: PROVISIONING_STATUS })
        .whereNull('archived_at')
        .select('id', 'user_id');
    } catch (err) {
      logger.error(err, 'Failed to load unfinished provisioning sessions on startup');
      return;
    }
    for (const session of stuck) {
      const user = { id: session.user_id };
      try {
        await failSessionProvisioning(
          this.app,
          session.id,
          user,
          new Error('server restarted before setup finished')
        );
        counts.stopped++;
      } catch (err) {
        counts.failed++;
        logger.error(
          { err, sessionId: session.id },
          'Failed to abandon unfinished provisioning session'
        );
      }
    }
  }

  /** Sessions archived before status was persisted — fix `archiving` → `archived`. */
  async _repairArchivedSessionStatus() {
    const db = this.app.get('db');
    try {
      await db('sessions')
        .whereNotNull('archived_at')
        .where({ status: ARCHIVING_STATUS })
        .update({ status: ARCHIVED_STATUS });
    } catch (err) {
      logger.error(err, 'Failed to repair archived session status on startup');
    }
  }

  /**
   * Non-primary builders and subagents have no process behind them after a reboot and
   * nothing re-spawns them. Capture every child left mid-turn (`running` only; `approval`
   * children are waiting on the user and are left unchanged) in any session — the primary's
   * restart prompt reports them, then
   * `_settleStaleChildAgents` resumes the resumable ones and stops the rest.
   */
  async _listStaleChildAgents() {
    const db = this.app.get('db');
    try {
      return await db('agents')
        .whereIn('agent_type', ['builder', 'subagent'])
        .where('is_primary', 0)
        .where('status', 'running')
        .select('*');
    } catch (err) {
      logger.error(err, 'Failed to load stale child agents on startup');
      return [];
    }
  }

  /** Resumability of a stale child agent (SDK transcript id persisted on its row). */
  async _childAgentResumable(session, child) {
    try {
      const agentService = await getAgentServiceForAgent(this.app, child);
      if (typeof agentService?.isInterruptedSessionResumable !== 'function') return false;
      return await agentService.isInterruptedSessionResumable(session, { agent: child });
    } catch (err) {
      logger.warn(
        { agentId: child.id, err: err?.message },
        'Failed to check child agent resumability'
      );
      return false;
    }
  }

  /**
   * Bullet list for the primary's restart prompt describing each interrupted child, so
   * the resumed primary knows which of its subagents are coming back and which are gone.
   */
  async _childRestartNote(session, children) {
    if (!children.length) return '';
    const lines = [];
    for (const child of children) {
      const label = child.ref != null ? `#${child.ref} "${child.name}"` : `"${child.name}"`;
      const resumable = await this._childAgentResumable(session, child);
      lines.push(
        resumable
          ? `- ${label} — interrupted; it will be resumed automatically`
          : `- ${label} — interrupted; it could not be resumed and was stopped`
      );
    }
    return [
      '',
      'Other agents in this session were also interrupted by the restart:',
      ...lines,
      'Re-synchronize with ListAgents / WatchAgent as needed, and do not redo work a resumed subagent is already doing.',
    ].join('\n');
  }

  /**
   * Resume what can be resumed of the interrupted children captured at boot; stop the rest.
   * Runs after the primaries are resumed: a resumed child with an `agent_observers` wake-up
   * subscription that finishes early must not wake its parent before the parent's own
   * restart prompt has been injected (the wake would start a parent turn and the injection
   * would be rejected as a turn mismatch).
   */
  async _settleStaleChildAgents(staleChildren, counts) {
    for (const child of staleChildren) {
      try {
        const session = await this.app
          .get('db')('sessions')
          .where({ id: child.session_id })
          .first();
        const primary = session
          ? await getPrimaryBuilderAgent(this.app.get('db'), session.id)
          : null;
        if (isBuilderAgentAwaitingUser(primary)) {
          continue;
        }
        const dispatchable =
          session && !session.archived_at && !(session.repo_full_name && !session.session_path);
        if (!dispatchable || !(await this._childAgentResumable(session, child))) {
          await this._stopChildAgent(child);
          counts.childrenStopped++;
          continue;
        }
        await this._restartChildAgent(session, child);
        counts.childrenRestarted++;
      } catch (err) {
        logger.error({ err, agentId: child.id }, 'Failed to settle stale child agent on startup');
      }
    }
  }

  async _stopChildAgent(child) {
    await this.app
      .get('db')('agents')
      .where({ id: child.id })
      .update({ status: 'stopped', active_turn_id: null });
  }

  /** Same injection pattern as the primary restart: persist the nudge, then dispatch manually. */
  async _restartChildAgent(session, child) {
    const userParams = { user: { id: session.user_id } };
    const created = await this.app.service('messages').create(
      {
        session_id: session.id,
        type: 'user',
        subtype: 'baguette',
        message_json: JSON.stringify({
          type: 'user',
          source: 'baguette',
          message: { role: 'user', content: RESTART_PROMPT },
          title: 'Server restarted',
        }),
        ...sessionMessageIdentity(child),
      },
      { ...userParams, _skipAgentDispatch: true }
    );
    const childService = await getAgentServiceForAgent(this.app, child);
    if (typeof childService?.handleMessageCreated === 'function') {
      await childService.handleMessageCreated(created);
    }
  }

  /**
   * Archive was waiting on worktree cleanup when the process died. Finish wiping
   * the worktree and set `archived_at` / `archived` status.
   */
  async _completeInterruptedArchives(counts) {
    const db = this.app.get('db');
    let stuck;
    try {
      stuck = await db('sessions')
        .where({ status: ARCHIVING_STATUS })
        .whereNull('archived_at')
        .select('id');
    } catch (err) {
      logger.error(err, 'Failed to load unfinished archive sessions on startup');
      return;
    }
    for (const session of stuck) {
      try {
        await this._finalizeRemoval(session.id);
        counts.stopped++;
      } catch (err) {
        counts.failed++;
        logger.error({ err, sessionId: session.id }, 'Failed to complete interrupted archive');
      }
    }
  }

  async _stopInterruptedSession(sessionId, userParams, reason) {
    // `can_continue` drives the chat's one-click Continue button — the manual fallback for
    // everything auto-restart could not pick up itself.
    await this._postStatusMessage(sessionId, userParams, `Server restarted — ${reason}`, {
      can_continue: true,
    });
    await this.app.service('sessions').patch(sessionId, { status: 'stopped' }, userParams);
    await this._forceStopPrimaryBuilder(sessionId, userParams.user?.id);
  }

  /**
   * Clear a primary builder's stale in-turn status left behind by a restart. Without this the
   * agent row stays `running` forever: tied-session loops skip every occurrence ("Previous run
   * was still in progress"), and queued messages never dispatch. No-ops unless the builder is
   * actually marked in-turn, so freshly resumed turns are untouched.
   */
  async _forceStopPrimaryBuilder(sessionId, userId) {
    const builder = await getPrimaryBuilderAgent(this.app.get('db'), sessionId);
    if (!builder || (builder.status !== 'running' && builder.status !== 'approval')) return;
    await patchAgentInternal(
      this.app,
      builder.id,
      { status: 'stopped', active_turn_id: null },
      userId
    );
  }

  async _postStatusMessage(sessionId, userParams, status, extra = {}, agentOverride = null) {
    const session = await this.app.get('db')('sessions').where({ id: sessionId }).first();
    if (!session) return null;
    const builder = agentOverride || (await getPrimaryBuilderAgent(this.app.get('db'), sessionId));
    if (!builder) return null;
    return this.app.service('messages').create(
      {
        session_id: sessionId,
        type: 'system',
        subtype: 'status',
        message_json: JSON.stringify({ type: 'system', subtype: 'status', status, ...extra }),
        ...sessionMessageIdentity(builder),
      },
      userParams
    );
  }

  async getTaskEnv(sessionId, _taskKey = null) {
    return buildTaskEnv(this.app.get('db'), sessionId);
  }

  async getInterpolateOpts(sessionId) {
    return getInterpolateOptsForSession(this.app.get('db'), sessionId);
  }

  async getInterpolatedCommand(sessionId, command) {
    return interpolateTaskCommand(this.app.get('db'), sessionId, command);
  }

  async getInterpolatedConfigValue(sessionId, value) {
    return interpolateTaskConfigValue(this.app.get('db'), sessionId, value);
  }

  /** @deprecated Use getInterpolatedConfigValue */
  async getInterpolatedDockerContainer(sessionId, container) {
    return this.getInterpolatedConfigValue(sessionId, container);
  }

  async removeByRepoId(repoId, params) {
    const db = this.app.get('db');
    let query = db('sessions').where({ repo_id: repoId }).whereNull('archived_at');
    const scopedUserId = params?.user?.id;
    if (scopedUserId != null) {
      query = query.where({ user_id: scopedUserId });
    }
    const sessions = await query;
    for (const session of sessions) {
      await this.archive(session.id, params);
    }
  }

  async archive(data, params = {}) {
    const id = params.resolvedSession?.id ?? data?.id ?? data;
    let session = params.resolvedSession;
    if (!session) {
      const query = this.options.Model('sessions').where({ id });
      if (params?.provider) {
        query.where({ user_id: params?.user?.id });
      }
      session = await query.first();
      if (!session) throw new NotFound('Session not found');
    }
    if (session.archived_at) throw new BadRequest('Session already archived');
    if (session.status === PROVISIONING_STATUS) {
      this._provisioningAbortSessionIds.add(id);
      await unstickProvisioningSessionRow(this.app, id);
      session = await this._getSessionRow(id, params);
      if (!session) throw new NotFound('Session not found');
      if (session.archived_at) throw new BadRequest('Session already archived');
    }
    if (this._archivePendingSessionIds.has(id)) {
      throw new BadRequest('Session is already being archived');
    }

    this._archivePendingSessionIds.add(id);
    try {
      await this._maybeCloseDraftPrOnArchive(session, params);

      if (session.status !== ARCHIVING_STATUS) {
        session = await this.app
          .service('sessions')
          .patch(
            id,
            { status: ARCHIVING_STATUS },
            { provider: undefined, user: { id: session.user_id } }
          );
      }

      await this._stopAllBuilderAgents(session);
      await this._stopReviewer(session);
      await this._runCleanupAndFinalize(session);
      const archived = await this.options.Model('sessions').where({ id }).first();
      if (!params?.skipTelegramTopicSync) {
        void syncTelegramTopicClosedState(this.app, archived, { closed: true }).catch(() => {});
      }
      return archived;
    } finally {
      this._provisioningAbortSessionIds.delete(id);
      this._archivePendingSessionIds.delete(id);
    }
  }

  async _maybeCloseDraftPrOnArchive(session, params) {
    if (!queryFlagEnabled(params?.query?.close_pr)) return;
    if (!session.pr_number) throw new BadRequest('No pull request to close');
    if (session.pr_status !== 'draft') {
      throw new BadRequest('Only draft pull requests can be closed when archiving');
    }
    const user = await this.app.service('users').get(session.user_id, {});
    const token = getGithubToken(user);
    if (!token) throw new BadRequest('No GitHub token configured');
    await closePR(token, session.repo_full_name, session.pr_number);
    await this.app
      .service('sessions')
      .patch(
        session.id,
        { pr_status: 'closed' },
        { provider: undefined, user: { id: session.user_id } }
      );
  }

  async _runCleanupAndFinalize(session) {
    if (session.session_path) {
      const baguetteConfig = await loadBaguetteConfig(session.session_path);
      const cleanupCommand = getScriptBlock(resolveConfigSessionBlock(baguetteConfig).cleanup);
      if (cleanupCommand) {
        try {
          await this.app.service('tasks').create(
            {
              session_id: session.id,
              command: cleanupCommand,
              label: 'baguette:cleanup',
              skipInit: true,
              // Infrastructure, not agent-owned: a concurrent stop-turn must not
              // kill the cleanup before it finalizes session removal.
              origin: 'user',
              onExit: async () => {
                try {
                  await this._finalizeRemoval(session.id);
                } catch (err) {
                  logger.error(err, 'session deletion error after cleanup');
                }
              },
            },
            { user: { id: session.user_id } }
          );
          return;
        } catch (err) {
          logger.error(err, 'session.cleanup task error');
        }
      }
    }
    await this._finalizeRemoval(session.id);
  }

  /** Deletes the Slack files saved for a session (a global session's attachments included). */
  async _removeSlackFiles(session) {
    try {
      const dirs = [slackSessionFilesDir(session.id)];
      if (session.integration_id) {
        const threads = await this.app
          .get('db')('integration_threads')
          .where({ session_id: session.id })
          .select('external_chat_id', 'external_thread_id');
        for (const { external_chat_id, external_thread_id } of threads) {
          dirs.push(
            slackFilesDir(
              session.integration_id,
              session.user_id,
              external_chat_id,
              external_thread_id
            )
          );
        }
      }
      await removeSlackFileDirs(dirs);
    } catch (err) {
      logger.warn({ err: err.message, sessionId: session.id }, 'Failed to remove Slack files');
    }
  }

  async _finalizeRemoval(sessionId) {
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    const repo = session?.repo_id ? await db('repos').where({ id: session.repo_id }).first() : null;
    try {
      await deleteAllSessionImagesForArchive(this.app, sessionId);
    } catch (err) {
      logger.warn(
        { err: err?.message, sessionId },
        'Failed to remove session images while archiving'
      );
    }
    try {
      await deleteAllSessionFilesForArchive(this.app, sessionId);
    } catch (err) {
      logger.warn(
        { err: err?.message, sessionId },
        'Failed to remove session files while archiving'
      );
    }
    await trimSessionMessagesForArchive(db, sessionId);
    if (isGlobalSession(session)) {
      await removeIntegrationSessionWorkspace(session);
    } else {
      await teardownSubagentWorktreesForSessionArchive(this.app, sessionId, session, repo);
      await removeWorktree(session, repo, { keepLocalBranch: true });
    }
    this.app.service('tasks').deleteSessionTasks(sessionId);
    if (session?.short_id) {
      await removeSessionDockerResources(session.short_id).catch((err) =>
        logger.warn({ err: err.message, sessionId }, 'Failed to remove session docker volume')
      );
    }
    await this._removeSlackFiles(session);
    await this._deleteStrongLoopsTiedToSession(sessionId);
    const archivedAt = new Date().toISOString();
    // Only mark archived after the worktree is gone so a later create cannot
    // reuse the branch while files are still on disk.
    await db('sessions')
      .where({ id: sessionId })
      .whereNull('archived_at')
      .update({ archived_at: archivedAt, session_path: null, status: ARCHIVED_STATUS });
    const updated = await db('sessions').where({ id: sessionId }).first();
    this.emit('patched', withoutShortId(updated));
  }

  /**
   * Strong (session-created) loops live and die with that session. Weak loops stay
   * so the next run can start a replacement session.
   */
  async _deleteStrongLoopsTiedToSession(sessionId) {
    const db = this.app.get('db');
    const tied = await db('loops')
      .where({ session_id: sessionId, created_from_session: true })
      .select('id', 'user_id');
    if (!tied.length) return;
    const loopsService = this.app.services?.loops;
    for (const loop of tied) {
      if (loopsService) {
        await this.app.service('loops').remove(loop.id, { user: { id: loop.user_id } });
      } else {
        await db('loops').where({ id: loop.id }).del();
      }
    }
  }

  async _stopAllBuilderAgents(session, { notifyWatchers = false } = {}) {
    const db = this.app.get('db');
    const agents = await listAgentsForSession(db, session.id);
    // Session stop halts every agent here together. In-session observers (the parent
    // of a subagent) are part of that stop, so waking them would undo it. External
    // watchers still get a ping. Archive passes notifyWatchers false.
    const excludeObserverAgentIds = notifyWatchers ? agents.map((row) => row.id) : [];
    for (const agent of agents) {
      if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') continue;
      const active = agent.status === 'running' || agent.status === 'approval';
      try {
        if (agent.is_primary) {
          const svc = await getAgentServiceForSession(this.app, session);
          await svc.stopSession(session.id);
        } else if (active) {
          const svc = await getAgentServiceForAgent(this.app, agent);
          const activeKey = builderChatActiveKey(agent);
          if (typeof svc.stopTurn === 'function') {
            await svc.stopTurn(activeKey);
          } else if (typeof svc.stopSession === 'function') {
            await svc.stopSession(activeKey);
          }
        }
      } catch (err) {
        logger.warn(
          { sessionId: session.id, agentId: agent.id, err: err.message },
          'Failed to stop builder agent on session teardown'
        );
      }
      if (active) {
        await setAgentTurnTerminal(this.app, agent, session.user_id, 'stopped');
        if (notifyWatchers) {
          await notifyAgentStopped(this.app, agent, session.user_id, { excludeObserverAgentIds });
        }
      }
    }
  }

  async _stopReviewer(session) {
    const reviewTurn = getReviewAgentTurn(this.app);
    if (!reviewTurn) return;
    const reviewer = await getReviewerAgent(this.app.get('db'), session.id);
    if (!reviewer || (reviewer.status !== 'running' && reviewer.status !== 'approval')) return;
    try {
      await reviewTurn.stopReviewerAgent(session, reviewer);
    } catch (err) {
      logger.warn(
        { sessionId: session.id, err: err.message },
        'Failed to stop session reviewer on archive'
      );
    }
  }

  async _resumeInterruptedReviews() {
    const reviewTurn = getReviewAgentTurn(this.app);
    if (!reviewTurn) return;
    try {
      const reviewCounts = await reviewTurn.resumeInterrupted();
      if (reviewCounts && (reviewCounts.resumed || reviewCounts.failed)) {
        logger.info(reviewCounts, 'Recovered interrupted review(s) on startup');
      }
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to resume interrupted reviews on startup');
    }
  }

  async stop(data, params) {
    const session = params.resolvedSession;
    const wasProvisioning = session.status === PROVISIONING_STATUS;
    if (wasProvisioning) {
      // Cancel in-flight setup like archive does, so it can neither fail the
      // session afterwards (status 'failed') nor dispatch turns post-stop.
      this._provisioningAbortSessionIds.add(session.id);
      await unstickProvisioningSessionRow(this.app, session.id);
    }
    await this._stopAllBuilderAgents(session, { notifyWatchers: true });
    const builder = await getPrimaryBuilderAgent(this.app.get('db'), session.id);
    if (builder) {
      await setAgentTurnTerminal(this.app, builder, session.user_id, 'stopped');
    }
    await this.app
      .service('sessions')
      .patch(session.id, { status: 'stopped' }, { user: { id: session.user_id } });
    return { ok: true };
  }

  async commands(data, params) {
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

  async recipes(data, params) {
    const session = params.resolvedSession;
    const agentType = data?.agent_type;
    if (!session?.session_path || isGlobalSession(session)) {
      return resolveSessionChatRecipes(null, { agent_type: agentType });
    }
    const baguetteConfig = await loadBaguetteConfig(session.session_path);
    return resolveSessionChatRecipes(baguetteConfig, { agent_type: agentType });
  }

  async baguetteYaml(_data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path || isGlobalSession(session)) {
      return { yaml: null, missing: true };
    }
    const result = await readBaguetteConfigRaw(session.session_path);
    if (result.missing) return { yaml: null, missing: true };
    if (result.error) throw new BadRequest(result.error);
    return { yaml: result.yaml, missing: false };
  }

  async previewStatus(_data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path) return { services: [] };
    const baguetteConfig = await loadBaguetteConfig(session.session_path);
    const definitions = getPreviewServiceDefinitions(baguetteConfig, session.short_id);
    if (!definitions?.length) return { services: [] };

    const tasksService = this.app.service('tasks');
    const services = [];
    for (const def of definitions) {
      const task = tasksService.findLatestTaskByKey(session.id, def.task_label);
      let status = 'stopped';
      let task_id = null;
      let exit_code = null;
      const ports = {};

      if (task) {
        task_id = task.id;
        if (task.status === 'running' || task.status === 'waiting' || task.status === 'exiting') {
          const exposePort = def.expose ? task.ports[def.expose] : null;
          if (exposePort && (await isPortListening(exposePort))) {
            status = 'ready';
          } else {
            status = 'starting';
          }
          for (const [envVar, port] of Object.entries(task.ports)) {
            ports[envVar] = { port, listening: await isPortListening(port) };
          }
        } else {
          exit_code = task.exit_code;
          // A task we killed (Stop button, idle TTL) is stopped, not crashed, whatever the
          // exit code its child reported on SIGTERM.
          const killed = task.status === 'stopped' || !!task.kill_reason;
          status = !killed && exit_code != null && exit_code !== 0 ? 'crashed' : 'stopped';
        }
      }

      let allowed_ip = null;
      if (
        session.is_preview_ip_public &&
        (status === 'ready' || status === 'starting') &&
        def.url
      ) {
        const key = this._previewServiceProxyKey(session, def.name, baguetteConfig);
        const proxyState = key ? this.app.get('devProxy')?.states.get(key) : null;
        allowed_ip = proxyState?.starterIp ?? null;
      }

      services.push({
        name: def.name,
        display_name: def.display_name,
        description: def.description ?? null,
        url: def.url,
        deep_link_url: def.deep_link_url,
        expose: def.expose,
        task_key: def.task_key,
        task_label: def.task_label,
        task_id,
        status,
        exit_code,
        ports,
        allowed_ip,
      });
    }
    return { services };
  }

  _previewServiceProxyKey(session, serviceName, baguetteConfig) {
    const definitions = getPreviewServiceDefinitions(baguetteConfig, session.short_id);
    const def = definitions?.find((d) => d.name === serviceName);
    if (!def?.url) return null;
    try {
      return new URL(def.url).hostname;
    } catch {
      return null;
    }
  }

  _attachPreviewServiceToDevProxy(session, serviceName, baguetteConfig, task, params) {
    const key = this._previewServiceProxyKey(session, serviceName, baguetteConfig);
    const serviceConfig = resolvePreviewServiceConfig(baguetteConfig, serviceName);
    if (!key || !serviceConfig?.expose) return;
    const devProxy = this.app.get('devProxy');
    devProxy?.attachWebserverTask(key, task, serviceConfig.expose, {
      starterIp: params.clientIp ?? null,
    });
  }

  async startPreviewService(data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path) throw new BadRequest('Session has no worktree');
    const baguetteConfig = await loadBaguetteConfig(session.session_path);
    const services = resolveServicesConfig(baguetteConfig);
    if (!services?.length) {
      throw new BadRequest('No preview services are configured for this session');
    }
    let serviceName = data?.service;
    if (!serviceName) {
      if (services.length === 1) serviceName = services[0].name;
      else
        throw new BadRequest(
          'Preview service name is required when multiple services are configured'
        );
    }
    const serviceConfig = resolvePreviewServiceConfig(baguetteConfig, serviceName);
    if (!serviceConfig) {
      throw new BadRequest(`No preview service "${serviceName}" configured`);
    }

    const lookupKey = previewTaskLookupKey(serviceConfig);
    const tasksService = this.app.service('tasks');
    // Start clears then starts, like the preview page's Retry button: stop whatever task is
    // running for this service and boot a fresh one (attaching it below drops the old proxy
    // state and its logs).
    const running = tasksService._findRunningTask(session.id, lookupKey);
    if (running) await running.kill();

    const created = await tasksService.create(
      {
        session_id: session.id,
        task_key: serviceConfig.taskKey,
        // Marked 'preview' so stop-turn never kills the devproxy-attached server.
        origin: 'preview',
      },
      // Internal call: omit `provider` so `only()` does not strip fields.
      { user: params.user, clientIp: params.clientIp }
    );
    const task = tasksService.getTask(created.id);
    if (task) {
      this._attachPreviewServiceToDevProxy(session, serviceName, baguetteConfig, task, params);
    }
    return created;
  }

  async diff(data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path || isGlobalSession(session)) return { diff: '' };
    const cwd = resolveDataDirRelativePath(session.session_path);
    try {
      const user = await this.app.service('users').get(session.user_id, {});
      const auth = await sessionGitAuth(this.app, session, user);
      const currentBranch = session.remote_branch || session.local_branch;
      await Promise.all([
        session.base_branch ? gitFetch(cwd, auth, session.base_branch).catch(() => {}) : null,
        currentBranch && currentBranch !== session.base_branch
          ? gitFetch(cwd, auth, currentBranch).catch(() => {})
          : null,
      ]);
      const commitSha =
        data && typeof data === 'object' && data.commit && data.commit !== 'all'
          ? String(data.commit)
          : null;
      const requestedFile =
        data && typeof data === 'object' && data.file_path ? String(data.file_path).trim() : null;
      const knownFileByFile = data && typeof data === 'object' && data.file_by_file === true;
      const getFullDiff = (opts) =>
        commitSha
          ? gitShowCommitDiff(cwd, commitSha, opts)
          : gitDiff(cwd, session.base_branch, opts);
      const getFileList = () =>
        commitSha ? gitShowCommitNumstat(cwd, commitSha) : gitDiffNumstat(cwd, session.base_branch);
      const getFileDiff = (filePath) =>
        commitSha
          ? gitShowCommitDiff(cwd, commitSha, { filePath })
          : gitDiff(cwd, session.base_branch, { filePath });
      const { diff, file_by_file, file_path } = await resolveSessionDiffResponse({
        getFullDiff,
        getFileList,
        getFileDiff,
        requestedFile,
        knownFileByFile,
      });
      return {
        diff,
        file_by_file,
        file_path,
        commit_sha: commitSha,
      };
    } catch (err) {
      return { diff: '', error: err.message };
    }
  }

  async changedFiles(data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path || isGlobalSession(session)) {
      return { files: [], commit: null };
    }
    const cwd = resolveDataDirRelativePath(session.session_path);
    const commitSha =
      data && typeof data === 'object' && data.commit && data.commit !== 'all'
        ? String(data.commit)
        : null;
    try {
      if (!commitSha && session.base_branch) {
        const user = await this.app.service('users').get(session.user_id, {});
        const auth = await sessionGitAuth(this.app, session, user);
        await gitFetch(cwd, auth, session.base_branch).catch(() => {});
      }
      const files = commitSha
        ? await gitShowCommitNumstat(cwd, commitSha)
        : await gitDiffNumstat(cwd, session.base_branch);
      return { files, commit: commitSha };
    } catch (err) {
      return { files: [], commit: commitSha, error: err.message };
    }
  }

  async sessionGitStatus(_data, params) {
    const session = params.resolvedSession;
    return computeSessionGitStatus(session);
  }

  async sessionUsage(_data, params) {
    const session = params.resolvedSession;
    const db = this.app.get('db');
    const rows = await db('usage')
      .where({ session_id: session.id })
      .select('agent_type', 'model', 'agent_sdk')
      .sum('cost_usd as cost_usd')
      .sum('input_tokens as input_tokens')
      .sum('output_tokens as output_tokens')
      .sum('cache_read_tokens as cache_read_tokens')
      .sum('cache_write_tokens as cache_write_tokens')
      .sum('total_tokens as total_tokens')
      .groupByRaw('agent_type, model, agent_sdk')
      .orderBy('agent_type')
      .orderBy('model');

    const breakdown = rows.map((r) => ({
      agent_type: normalizeUsageAgentType(r.agent_type),
      model: r.model || 'unknown',
      agent_sdk: r.agent_sdk || 'claude',
      cost_usd: parseFloat(r.cost_usd ?? 0),
      input_tokens: Number(r.input_tokens ?? 0),
      output_tokens: Number(r.output_tokens ?? 0),
      cache_read_tokens: Number(r.cache_read_tokens ?? 0),
      cache_write_tokens: Number(r.cache_write_tokens ?? 0),
      total_tokens: Number(r.total_tokens ?? 0),
    }));

    const totals = breakdown.reduce(
      (acc, row) => ({
        total_tokens: acc.total_tokens + row.total_tokens,
        cost_usd: acc.cost_usd + row.cost_usd,
        input_tokens: acc.input_tokens + row.input_tokens,
        output_tokens: acc.output_tokens + row.output_tokens,
      }),
      { total_tokens: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0 }
    );

    const by_agent = [...(await listAgentCostsForSession(db, session.id))].map(
      ([agent_id, cost_usd]) => ({ agent_id, cost_usd })
    );

    return { totals, breakdown, by_agent };
  }

  /** Slack side of a global session session: its owner and the people it listens to besides them. */
  async sessionSlack(_data, params) {
    const session = params.resolvedSession;
    if (!session.integration_id) return { linked: false };
    const integration = await this.app
      .get('db')('integrations')
      .where({ id: session.integration_id })
      .first();
    if (integration?.type !== 'slack') return { linked: false };
    const db = this.app.get('db');
    const slackApp = await this.app.service('admin/slack').get(session.integration_id, {});
    const [ownerId, allowedIds] = await Promise.all([
      slackIdOf(db, session.integration_id, session.user_id),
      allowedSlackIds(db, session.id),
    ]);
    const handle = (id) => slackUserHandle(slackApp.bot_token, id);
    return {
      linked: true,
      workspace: slackApp.team_name ?? slackApp.name,
      owner: ownerId ? await handle(ownerId) : null,
      allowed: await Promise.all(allowedIds.map(handle)),
    };
  }

  /** Replaces the people the global session listens to (the owner is always one of them). */
  async setSlackAllowedUsers(data, params) {
    const session = params.resolvedSession;
    if (!session.integration_id) throw new BadRequest('This session is not a Slack global session');
    const integration = await this.app
      .get('db')('integrations')
      .where({ id: session.integration_id })
      .first();
    if (integration?.type !== 'slack') {
      throw new BadRequest('This session is not a Slack global session');
    }
    if (params.user?.id !== session.user_id) {
      throw new Forbidden('Only the session owner can change who the global session listens to');
    }
    const usernames = Array.isArray(data?.usernames) ? data.usernames : [];
    const db = this.app.get('db');
    const slackApp = await this.app.service('admin/slack').get(session.integration_id, {});
    const { ids, unknown } = await resolveSlackUsernames(slackApp.bot_token, usernames);
    if (unknown.length) throw new BadRequest(`Unknown Slack users: ${unknown.join(', ')}`);
    const ownerId = await slackIdOf(db, session.integration_id, session.user_id);
    await setAllowedSlackIds(
      db,
      session.id,
      ids.filter((id) => id !== ownerId)
    );
    return this.sessionSlack(data, params);
  }

  async branchCommits(_data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path || isGlobalSession(session)) {
      return { commits: [] };
    }
    const cwd = resolveDataDirRelativePath(session.session_path);
    try {
      const user = await this.app.service('users').get(session.user_id, {});
      const auth = await sessionGitAuth(this.app, session, user);
      const currentBranch = session.remote_branch || session.local_branch;
      await Promise.all([
        session.base_branch ? gitFetch(cwd, auth, session.base_branch).catch(() => {}) : null,
        currentBranch && currentBranch !== session.base_branch
          ? gitFetch(cwd, auth, currentBranch).catch(() => {})
          : null,
      ]);
      const commits = await gitLogSinceBase(cwd, session.base_branch);
      return { commits };
    } catch (err) {
      return { commits: [], error: err.message };
    }
  }

  async shas(data, params) {
    const session = params.resolvedSession;
    if (!session?.session_path || isGlobalSession(session)) {
      return { localSha: null, remoteSha: null };
    }
    const cwd = resolveDataDirRelativePath(session.session_path);
    try {
      const user = await this.app.service('users').get(session.user_id, {});
      const auth = await sessionGitAuth(this.app, session, user);
      const branch = data.branch || session.remote_branch || session.local_branch;
      const sourceBranch =
        typeof data?.source_branch === 'string' && data.source_branch.trim()
          ? data.source_branch.trim()
          : null;
      if (branch) await gitFetch(cwd, auth, branch).catch(() => {});
      return await gitLocalAndRemoteSha(cwd, branch || null, sourceBranch);
    } catch (err) {
      return { localSha: null, remoteSha: null, error: err.message };
    }
  }

  /**
   * Create a user message targeting a session agent (id, config, model, params).
   * Defaults to the primary builder. Pass `agent_id` for replies to that agent
   * (AskUserQuestions / plan buttons) so extra builders get the follow-up turn.
   * Does not use the chat composer’s selected agent.
   */
  async createDefaultBuilderMessage(data, params) {
    const session = params.resolvedSession;
    const db = this.app.get('db');
    const builder =
      data.agent_id != null
        ? await db('agents').where({ id: data.agent_id, session_id: session.id }).first()
        : await getPrimaryBuilderAgent(db, session.id);
    if (!builder) throw new BadRequest('Agent not found');

    let messageJson = buildUserTurnMessageJson(data.content);
    if (data.subtype === 'ask_user_answer') {
      messageJson = buildAskUserAnswerMessageJson(data.content, data.answers ?? []);
    } else if (data.subtype === 'plan_proceed') {
      messageJson = buildPlanProceedMessageJson(data.content);
    }

    const payload = {
      session_id: session.id,
      type: 'user',
      message_json: messageJson,
      ...sessionMessageIdentity(builder),
    };
    if (data.subtype) payload.subtype = data.subtype;
    if (data.force) payload.force = true;

    return this.app.service('messages').create(payload, {
      user: params.user,
      provider: params.provider,
    });
  }

  async merge(data, params) {
    const session = params.resolvedSession;
    const user = await this.app.service('users').get(session.user_id, {});
    const db = this.app.get('db');
    const repo = session?.repo_id ? await db('repos').where({ id: session.repo_id }).first() : null;
    if (await sessionRepoIsLocal(this.app, session)) {
      if (!session?.session_path) throw new BadRequest('Session has no worktree');
      if (!session.base_branch) throw new BadRequest('No base branch configured');
      const sourceBranch = session.local_branch || session.remote_branch;
      if (!sourceBranch) throw new BadRequest('No session branch to merge');
      const mainRepoPath = resolveRepoPath(repo);
      if (!mainRepoPath) throw new BadRequest('Repository path not found');
      const cwd = resolveDataDirRelativePath(session.session_path);
      try {
        await gitMergeSessionIntoBase({
          worktreePath: cwd,
          mainRepoPath,
          baseBranch: session.base_branch,
          sourceBranch,
        });
      } catch (err) {
        if (err?.conflict) throw new BadRequest(err.message);
        throw err;
      }
      await this.app
        .service('sessions')
        .patch(
          session.id,
          { pr_status: 'merged' },
          { provider: undefined, user: { id: session.user_id } }
        );
      if (data?.archive) {
        void this.archive(session.id, params).catch((archiveErr) => {
          logger.warn(
            { sessionId: session.id, err: archiveErr?.message },
            'Archive after merge failed'
          );
        });
      }
      return { ok: true, merged: true, archived: !!data?.archive, local: true };
    }

    if (!session?.pr_number) throw new BadRequest('No PR to merge');
    const token = getGithubToken(user);
    if (!token) throw new BadRequest('No GitHub token configured');
    if (session.pr_status === 'draft') {
      await markPRReady(token, session.repo_full_name, session.pr_number);
    }
    await mergePR(token, session.repo_full_name, session.pr_number);
    await this.app
      .service('sessions')
      .patch(
        session.id,
        { pr_status: 'merged' },
        { provider: undefined, user: { id: session.user_id } }
      );
    if (data?.archive) {
      void this.archive(session.id, params).catch((err) => {
        logger.warn({ sessionId: session.id, err: err?.message }, 'Archive after merge failed');
      });
    }
    return { ok: true, merged: true, archived: !!data?.archive };
  }

  async setPrDraft(data, params) {
    const session = params.resolvedSession;
    if (!session?.pr_number) throw new BadRequest('No pull request');
    const draft = data?.draft;
    if (typeof draft !== 'boolean') throw new BadRequest('draft must be a boolean');
    const status = session.pr_status ?? 'open';
    if (status === 'merged' || status === 'closed') {
      throw new BadRequest('Cannot change draft status for a closed pull request');
    }
    const user = await this.app.service('users').get(session.user_id, {});
    const token = getGithubToken(user);
    if (!token) throw new BadRequest('No GitHub token configured');
    if (draft) {
      await markPRDraft(token, session.repo_full_name, session.pr_number);
    } else {
      await markPRReady(token, session.repo_full_name, session.pr_number);
    }
    const pr_status = draft ? 'draft' : 'open';
    await this.app
      .service('sessions')
      .patch(session.id, { pr_status }, { provider: undefined, user: { id: session.user_id } });
    return { ok: true, pr_status };
  }

  async pull(_data, params) {
    const session = params.resolvedSession;
    if (isGlobalSession(session)) throw new BadRequest('Global sessions cannot pull');
    if (!session?.session_path) throw new BadRequest('Session has no worktree');
    if (!session.remote_branch) throw new BadRequest('No remote branch to pull');
    const cwd = resolveDataDirRelativePath(session.session_path);
    const user = await this.app.service('users').get(session.user_id, {});
    const auth = await sessionGitAuth(this.app, session, user);
    if (auth.mode === 'local') throw new BadRequest('This repository has no remote to pull from');
    if (auth.mode === 'github' && !auth.token) {
      throw new BadRequest('No GitHub token configured');
    }
    try {
      const result = await gitPull(cwd, session.remote_branch, auth);
      if (result?.message) {
        return { ok: true, message: result.message };
      }
      return { ok: true };
    } catch (err) {
      const message = err?.message || 'Pull failed';
      const conflict = /CONFLICT|conflict/i.test(message);
      const badRequest = new BadRequest(message);
      if (conflict) badRequest.data = { conflict: true };
      throw badRequest;
    }
  }

  async push(data, params) {
    const session = params.resolvedSession;
    if (isGlobalSession(session)) throw new BadRequest('Global sessions cannot push');
    if (!session?.session_path) throw new BadRequest('Session has no worktree');
    const requestId = data?.request_id ?? null;
    const pushEvent = {
      session_id: session.id,
      user_id: session.user_id,
      ...(requestId ? { request_id: requestId } : {}),
    };
    this.emit('push:start', pushEvent);
    let pushOk = false;
    let pushFailure = null;
    let imageAttachmentFailures = [];
    try {
      const cwd = resolveDataDirRelativePath(session.session_path);
      const user = await this.app.service('users').get(session.user_id, {});
      const token = getGithubToken(user);
      const auth = await sessionGitAuth(this.app, session, user);
      if (auth.mode === 'local') throw new BadRequest('This repository has no remote to push to');
      if (auth.mode === 'github' && !auth.token) {
        throw new BadRequest('No GitHub token configured');
      }
      const forceMode = data?.forceMode ?? (data?.force ? 'lease' : null);
      const forceGit = forceMode === 'lease' || forceMode === 'force';
      const branch = data?.branch || session.remote_branch || session.local_branch || null;
      const requestedBranch = data?.branch ?? null;
      const sessionBranch = session.remote_branch || session.local_branch || null;
      const pushToAlternateBranch =
        requestedBranch != null &&
        requestedBranch !== sessionBranch &&
        (session.remote_branch == null || requestedBranch !== session.remote_branch);
      // Only governs creating a *new* PR; an existing PR is synced unless syncPr is false.
      const createPr = data?.createPr !== false;
      const syncPr = data?.syncPr !== false;
      const createNewPullRequest =
        data?.createNewPullRequest === true || data?.create_new_pull_request === true;
      const sourceBranch =
        typeof data?.source_branch === 'string' && data.source_branch.trim()
          ? data.source_branch.trim()
          : null;
      let commitsToPush = 0;
      if (!forceGit) {
        if (sourceBranch && branch) {
          commitsToPush = await gitCommitsToPush(cwd, branch, {
            missingOriginRefMeansUnpushed: true,
            localRef: sourceBranch,
          });
        } else if (pushToAlternateBranch && branch) {
          commitsToPush = await gitCommitsToPush(cwd, branch, {
            missingOriginRefMeansUnpushed: true,
          });
        } else {
          ({ commitsToPush } = await computeSessionGitStatus(session));
        }
      }
      const needsMetadataSync = syncPr && sessionNeedsPrMetadataSync(session);
      let pushedBranch = branch || session.remote_branch || session.local_branch;
      const isSessionBranchPush = session.remote_branch
        ? branch === session.remote_branch
        : branch === session.local_branch;
      if (sourceBranch && isSessionBranchPush) {
        await sessionPushWorktree.fastForwardWorktreeToSourceBranch(cwd, sourceBranch);
      }
      if (forceGit || commitsToPush > 0) {
        try {
          const result = await gitPush(cwd, auth, {
            branch,
            ...(sourceBranch ? { sourceBranch } : {}),
            force: forceMode === 'lease',
            forceOverwrite: forceMode === 'force',
          });
          pushedBranch = result.branch;
          if (isSessionBranchPush) {
            await this.app
              .service('sessions')
              .patch(
                session.id,
                { remote_branch: pushedBranch },
                { provider: undefined, user: { id: session.user_id } }
              );
          }
        } catch (err) {
          if (err.rejected) {
            const conflict = new BadRequest('Push failed due to a conflict');
            conflict.data = { conflict: true };
            throw conflict;
          }
          throw err;
        }
      } else if (
        !needsMetadataSync &&
        !session.pr_number &&
        !(createPr && (session.label || session.pr_description != null))
      ) {
        pushOk = true;
        return { ok: true };
      }
      const wantsPrSync =
        syncPr &&
        (session.pr_number || (createPr && (session.label || session.pr_description != null)));

      let prNumberForUpsert = session.pr_number;
      if (token && wantsPrSync && session.pr_number && session.repo_full_name) {
        let resolvedPrStatus = session.pr_status ?? null;
        if (!storedPrStatusSkipsGithubRefresh(resolvedPrStatus)) {
          try {
            resolvedPrStatus = await getPRStatus(token, session.repo_full_name, session.pr_number);
            if (resolvedPrStatus && resolvedPrStatus !== session.pr_status) {
              await this.app
                .service('sessions')
                .patch(
                  session.id,
                  { pr_status: resolvedPrStatus },
                  { provider: undefined, user: { id: session.user_id } }
                );
            }
          } catch {
            // non-fatal — rely on stored status
          }
        }
        if (isTerminalPrStatus(resolvedPrStatus)) {
          if (!createNewPullRequest) {
            const err = new BadRequest(
              `Pull request #${session.pr_number} is ${resolvedPrStatus}. Create a new pull request to sync changes to GitHub.`
            );
            err.data = { merged_pr: true, pr_status: resolvedPrStatus };
            throw err;
          }
          prNumberForUpsert = null;
        }
      }

      if (wantsPrSync && token) {
        const head = pushedBranch || session.remote_branch || session.local_branch;
        let userPrefix = '';
        let currentBaseBranch;
        let existingPrBody = '';
        if (session.pr_number) {
          try {
            const existingPr = await getOpenPRByNumber(
              token,
              session.repo_full_name,
              session.pr_number
            );
            existingPrBody = existingPr?.body ?? '';
            userPrefix = splitPrBody(existingPrBody).userPrefix;
            currentBaseBranch = existingPr?.base?.ref;
          } catch {
            // non-fatal — proceed without user prefix
          }
        }
        const baguetteConfig = session.session_path
          ? await loadBaguetteConfig(resolveDataDirRelativePath(session.session_path))
          : null;
        const previewUrl = getSessionPreviewUrl(session, baguetteConfig);
        const usageLines = await loadSessionFooterUsageLines(this.app.get('db'), session);
        const title = session.label || session.repo_full_name;
        let body = buildPrBody(
          userPrefix,
          withDescriptionLink(session.id, session.pr_description ?? ''),
          buildSessionFooter(session, { previewUrl, usageLines })
        );
        const hasImagePlaceholders = hasSessionImagePlaceholders(body);
        if (hasImagePlaceholders && prNumberForUpsert) {
          ({ body, failures: imageAttachmentFailures } = await this.resolvePrImagePlaceholders(
            session,
            token,
            prNumberForUpsert,
            body,
            existingPrBody
          ));
        }
        const pr = await upsertPR(token, {
          repoFullName: session.repo_full_name,
          prNumber: prNumberForUpsert,
          title,
          body,
          head: prNumberForUpsert ? undefined : head,
          baseBranch: session.base_branch,
          currentBaseBranch,
        });
        if (!prNumberForUpsert) {
          await this.app
            .service('sessions')
            .patch(
              session.id,
              { pr_url: pr.url, pr_number: pr.number, pr_status: 'open' },
              { provider: undefined, user: { id: session.user_id } }
            );
          if (hasImagePlaceholders) {
            // Images could only be attached once the PR existed — swap and sync one more time.
            const { body: resolvedBody, failures } = await this.resolvePrImagePlaceholders(
              session,
              token,
              pr.number,
              body,
              body
            );
            imageAttachmentFailures = failures;
            if (resolvedBody !== body) {
              await upsertPR(token, {
                repoFullName: session.repo_full_name,
                prNumber: pr.number,
                title,
                body: resolvedBody,
                baseBranch: session.base_branch,
              });
            }
          }
        }
        try {
          await groomSessionImages(this.app, session.id);
        } catch (err) {
          logger.warn(
            { err: err?.message, session_id: session.id },
            'Session image groom failed after PR description sync'
          );
        }
      }
      await this.app
        .service('sessions')
        .patch(
          session.id,
          { last_pushed_at: new Date().toISOString() },
          { provider: undefined, user: { id: session.user_id } }
        );
      pushOk = true;
      return { ok: true };
    } catch (err) {
      pushFailure = err;
      throw err;
    } finally {
      this.emit('push:complete', {
        ...pushEvent,
        ok: pushOk,
        ...(pushFailure && {
          message: pushFailure.message,
          conflict: Boolean(pushFailure.data?.conflict),
        }),
        ...(imageAttachmentFailures.length && { image_failures: imageAttachmentFailures }),
      });
      if (requestId) {
        try {
          const outcome = pushOk ? 'pushed' : 'failed';
          await persistGitPushApprovalOutcome(this.app, session, {
            requestId,
            outcome,
            errorMessage: pushFailure?.message ?? null,
          });
        } catch (err) {
          logger.warn(
            { err: err.message, sessionId: session.id, requestId },
            'Failed to persist GitPush approval outcome after push'
          );
        }
      }
    }
  }

  async recordGitPushApprovalOutcome(data, params) {
    const session = params.resolvedSession;
    const requestId = data?.request_id;
    const outcome = data?.outcome;
    if (!requestId || typeof requestId !== 'string') {
      throw new BadRequest('request_id is required');
    }
    if (!['canceled', 'pushed', 'failed'].includes(outcome)) {
      throw new BadRequest('outcome must be canceled, pushed, or failed');
    }
    const result = await persistGitPushApprovalOutcome(this.app, session, {
      requestId,
      outcome,
      errorMessage: data?.error_message ?? null,
    });
    return { ok: true, ...result };
  }

  async resolveMcpActionApproval(data, params) {
    const session = params.resolvedSession;
    const requestId = data?.request_id;
    const decision = data?.decision;
    if (!requestId || typeof requestId !== 'string') {
      throw new BadRequest('request_id is required');
    }
    if (decision !== 'accept' && decision !== 'deny') {
      throw new BadRequest('decision must be accept or deny');
    }
    return resolveMcpActionApproval(this.app, session, { requestId, decision });
  }

  async respondCreateSessionApproval(data, params) {
    const session = params.resolvedSession;
    const requestId = data?.request_id;
    const decision = data?.decision;
    if (!requestId || typeof requestId !== 'string') {
      throw new BadRequest('request_id is required');
    }
    if (decision !== 'approve' && decision !== 'reject') {
      throw new BadRequest('decision must be approve or reject');
    }
    return applyCreateSessionApproval(this.app, session, { requestId, decision });
  }

  async respondRequestMcpServerApproval(data, params) {
    const session = params.resolvedSession;
    const requestId = data?.request_id;
    const decision = data?.decision;
    if (!requestId || typeof requestId !== 'string') {
      throw new BadRequest('request_id is required');
    }
    if (decision !== 'approve' && decision !== 'reject') {
      throw new BadRequest('decision must be approve or reject');
    }
    return applyRequestMcpServerApproval(this.app, session, { requestId, decision });
  }

  /**
   * Resolves `{{image:…}}` placeholders the body still references and swaps
   * them for image URLs (GitHub-hosted asset URLs when image attach is
   * enabled, public image URLs otherwise). Unresolvable placeholders stay in
   * the body so the next push retries them. Returns the swapped body plus any
   * resolution failures so push can surface them.
   */
  async resolvePrImagePlaceholders(session, token, prNumber, bodyWithPlaceholders, existingPrBody) {
    let resolution = null;
    try {
      resolution = await this.app.service('session-images').resolveForPush(
        {
          session: { ...session, pr_number: prNumber },
          token,
          bodyWithPlaceholders,
          existingPrBody,
        },
        { user: { id: session.user_id }, provider: undefined }
      );
    } catch (err) {
      logger.warn({ err, session_id: session.id }, 'Resolving session image placeholders failed');
      return { body: bodyWithPlaceholders, failures: [] };
    }
    const failures = resolution?.failures ?? [];
    if (failures.length) {
      logger.warn(
        { session_id: session.id, failures },
        'Some session images could not be resolved for the PR'
      );
    }
    const resolvedById = resolution?.resolved ?? {};
    const body = interpolateSessionImagePlaceholders(
      bodyWithPlaceholders,
      (imageSlug) => resolvedById[imageSlug] ?? null
    );
    return { body, failures };
  }

  async getPrDetails(data, params) {
    const session = params.resolvedSession;
    if (!session?.pr_number) throw new BadRequest('Session has no PR');
    const user = await this.app.service('users').get(session.user_id, {});
    const token = getGithubToken(user);
    if (!token) throw new BadRequest('No GitHub token configured');
    const pr = await getOpenPRByNumber(token, session.repo_full_name, session.pr_number);
    return { title: pr.title, body: pr.body ?? '' };
  }

  /**
   * Limited description projection for the standalone description page
   * (`/session/:id/description`, linked from the GitHub PR body).
   *
   * Any signed-in user may read it: the content mirrors the public PR body
   * (label, pr_description, and the images the description references are all
   * published on GitHub), so viewing does not require the session to be
   * shared. Returns only description fields — never worktree paths, agent
   * identity, or other session internals. `session_accessible` reports
   * whether the viewer may also open the full session (owner or shared).
   */
  async getDescription(data, params) {
    const rawId = data != null && typeof data === 'object' ? data.id : data;
    const sessionId = Number.parseInt(rawId, 10);
    if (!Number.isInteger(sessionId)) throw new NotFound('Session not found');
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    if (!session) throw new NotFound('Session not found');

    const prDescription = session.pr_description ?? '';
    const imageSlugs = findSessionImagePlaceholders(prDescription);
    const images = imageSlugs.length
      ? await db('session_images')
          .where({ session_id: session.id })
          .whereIn('image_slug', imageSlugs)
          .select('id', 'image_slug', 'file_ext', 'alt_text', 'github_url')
      : [];

    const viewerId = params?.user?.id ?? null;
    return {
      id: session.id,
      label: session.label,
      repo_full_name: session.repo_full_name,
      pr_description: prDescription,
      session_accessible:
        viewerId != null && (session.user_id === viewerId || Boolean(session.is_shared)),
      images,
    };
  }

  async restore(data, params) {
    const session = params.resolvedSession;
    if (!session.archived_at) {
      throw new BadRequest('Can only restore archived sessions');
    }

    const db = this.app.get('db');

    // Check if worktree still exists
    const resolvedPath = session.session_path
      ? resolveDataDirRelativePath(session.session_path)
      : null;
    const worktreeExists = resolvedPath
      ? await fs
          .access(resolvedPath)
          .then(() => true)
          .catch(() => false)
      : false;

    const dbUpdate = { archived_at: null, status: 'stopped' };

    if (isGlobalSession(session)) {
      if (session.integration_id != null) {
        const workspace = await syncIntegrationSessionWorkspace(db, session);
        dbUpdate.session_path = workspace.relativePath;
      } else {
        dbUpdate.session_path = 'repos';
      }
    } else if (!worktreeExists) {
      const repo = session.repo_id
        ? await db('repos').where({ id: session.repo_id }).first()
        : null;
      if (!repo) throw new BadRequest('Session has no associated repository');
      const user = await this.app.service('users').get(session.user_id, {});
      const auth = gitAuthFromRepo(repo, {
        token: getGithubToken(user),
        userId: user?.id,
      });
      if (auth.mode === 'github' && !auth.token) {
        throw new BadRequest('No GitHub token configured');
      }

      const { branch, localBranch } = await resolveRestoreWorktreeBranches(
        resolveRepoPath(repo),
        session
      );
      if (!branch || !localBranch) throw new BadRequest('Session has no branch to restore to');

      const { worktreePath: absoluteWorktreePath } = await createWorktree(
        repo,
        branch,
        session.short_id,
        auth,
        { localBranch, baseBranch: session.base_branch }
      );
      dbUpdate.local_branch = localBranch;
      await configureWorktreeGitIdentity(absoluteWorktreePath, user);
      dbUpdate.session_path = path.relative(DATA_DIR, absoluteWorktreePath);
    }

    await db('sessions').where({ id: session.id }).update(dbUpdate);

    const restoreBuilder = await getPrimaryBuilderAgent(db, session.id);
    if (restoreBuilder) {
      await this.app.service('messages').create(
        {
          session_id: session.id,
          type: 'system',
          subtype: 'status',
          message_json: JSON.stringify({
            type: 'system',
            subtype: 'status',
            status: worktreeExists ? 'Session restored' : 'Session restored — worktree recreated',
          }),
          ...sessionMessageIdentity(restoreBuilder),
        },
        { user: { id: session.user_id } }
      );
    }

    const updated = await db('sessions').where({ id: session.id }).first();
    this.emit('patched', withoutShortId(updated));
    void syncTelegramTopicClosedState(this.app, updated, { closed: false }).catch(() => {});

    return { ok: true };
  }

  async remove(id, params = {}) {
    const query = this.options.Model('sessions').where({ id });
    if (params?.provider) {
      query.where({ user_id: params?.user?.id });
    }
    const session = await query.first();
    if (!session) throw new NotFound('Session not found');
    if (!session.archived_at) {
      throw new BadRequest('Archive the session before deleting it permanently');
    }
    if (session.status === ARCHIVING_STATUS) {
      throw new BadRequest('Session is still archiving');
    }

    const db = this.app.get('db');
    const sessionId = session.id;
    const agentIds = await db('agents').where({ session_id: sessionId }).pluck('id');

    await db.transaction(async (trx) => {
      if (agentIds.length) {
        await trx('usage').whereIn('agent_id', agentIds).update({ agent_id: null });
      }
      await trx('usage').where({ session_id: sessionId }).update({ session_id: null });
      await trx('queued_messages').where({ session_id: sessionId }).delete();
      await trx('session_user_state').where({ session_id: sessionId }).delete();
      await trx('session_messages').where({ session_id: sessionId }).delete();
      await trx('session_issues').where({ session_id: sessionId }).delete();
      await trx('session_todos').where({ session_id: sessionId }).delete();
      await trx('session_plans').where({ session_id: sessionId }).delete();
      await trx('agents').where({ session_id: sessionId }).delete();
      await trx('loops').where({ session_id: sessionId }).update({ session_id: null });
      await trx('loops').where({ last_session_id: sessionId }).update({ last_session_id: null });
      await trx('sessions').where({ id: sessionId }).delete();
    });

    this.app.service('tasks').deleteSessionTasks(sessionId);
    this.resetUsageTotals(sessionId);

    this.emit('removed', { id: sessionId });
    return { ok: true, id: sessionId };
  }

  async onMessageCreated(message) {
    const sessionId = message.session_id;
    if (!sessionId) return;
    if (message.type !== 'user') return;
    const db = this.app.get('db');
    const messageAgent =
      message.agent_id != null
        ? await db('agents').where({ id: message.agent_id, session_id: sessionId }).first()
        : null;
    if (messageAgent?.agent_type === 'reviewer') {
      await this.onReviewerMessageCreated(message);
      return;
    }

    const session = await db('sessions').where({ id: sessionId }).first();
    if (!session) return;
    if (
      session.archived_at ||
      session.status === ARCHIVING_STATUS ||
      session.status === ARCHIVED_STATUS
    )
      return;

    const builder =
      message.agent_id != null
        ? await db('agents').where({ id: message.agent_id }).first()
        : await getPrimaryBuilderAgent(db, sessionId);
    if (builder && builder.status !== 'running') {
      await patchAgentInternal(this.app, builder.id, { status: 'running' }, session.user_id);
    }
  }

  async onReviewerMessageCreated(message) {
    const sessionId = message.session_id;
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    if (!session || session.archived_at) return;

    const reviewer =
      message.agent_id != null
        ? await db('agents').where({ id: message.agent_id }).first()
        : await getReviewerAgent(db, sessionId);
    if (reviewer && reviewer.status !== 'running') {
      await patchAgentInternal(this.app, reviewer.id, { status: 'running' }, session.user_id);
    }
  }

  /**
   * Insert a usage row assembled by an SDK plugin / agent service, then optionally
   * add `costUsd` to `sessions.total_cost_usd`. Derivation (Claude token deltas,
   * Cursor token adjustment, model-rate pricing) stays on the plugin.
   *
   * @param {{ id: number, user_id: number, repo_full_name?: string|null }} session
   * @param {Record<string, unknown>} rowFields usage columns (`cost_usd`, tokens, `agent_sdk`, …)
   * @param {{ patchSessionCost?: boolean, costUsd?: number }} [opts]
   * @returns {Promise<number>} cost used for the optional session total patch
   */
  async insertUsageRow(session, rowFields, { patchSessionCost = false, costUsd } = {}) {
    if (!session) return 0;
    const db = this.app.get('db');
    const cost = Number(costUsd ?? rowFields.cost_usd ?? 0) || 0;
    await db('usage').insert({
      session_id: session.id,
      user_id: session.user_id,
      repo_full_name: session.repo_full_name,
      ...rowFields,
    });
    if (patchSessionCost && cost > 0) {
      const latest = await db('sessions').where({ id: session.id }).first();
      await this.app
        .service('sessions')
        .patch(
          session.id,
          { total_cost_usd: parseFloat(latest?.total_cost_usd ?? 0) + cost },
          { provider: undefined, user: { id: session.user_id } }
        );
    }
    return cost;
  }

  /**
   * Drop SDK running-total maps for a chat session or review turn. Plugins that
   * do not track totals no-op (`resetUsageTotals` is optional).
   */
  resetUsageTotals(totalsKey) {
    for (const plugin of listSdkPlugins()) {
      plugin.resetUsageTotals?.(totalsKey);
    }
  }

  async onTurnStart(sessionId) {
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    if (session) {
      this.emit('turn:start', { session_id: sessionId, user_id: session.user_id });
    }
  }

  /**
   * A subscription limit (or the session's usage limit) ended an agent turn.
   * Persists a status row, then per `usage_limit_action`: `stop` (and `continue`, once its
   * credits are spent) leaves the session stopped, `wait` schedules a "continue" message just
   * after the limit resets. Each resumed turn re-enters this path at the next limit, so a
   * waiting session keeps going through as many windows as the work needs.
   *
   * Never throws: the turn is already over, so a failure here is logged and the session just
   * stays stopped.
   *
   * @param {{label: string, sdk: string, reason: string, reset_at_ms?: number | null}} limit
   * @returns {Promise<{action: string, resume_at: string | null} | null>}
   */
  async onUsageLimit(sessionId, agentId, limit) {
    try {
      const db = this.app.get('db');
      const session = await db('sessions').where({ id: sessionId }).first();
      const agent = agentId != null ? await getAgentById(db, agentId) : null;
      if (!session || !agent) return null;

      const resetAtMs = limit.reset_at_ms ?? null;
      // `continue` also ends as `stop` here: it only gets this far once its credits are spent.
      let action = session.usage_limit_action === 'wait' ? 'wait' : 'stop';
      let resumeAtMs = null;
      let gaveUp = false;
      if (action === 'wait') {
        // No reset time: back off between retries and stop after a few, so a weekly limit
        // days from resetting does not start an agent turn every half hour.
        const attempt = resetAtMs == null ? (this.usageLimitRetries.get(sessionId) ?? 0) : 0;
        if (attempt >= MAX_UNKNOWN_RESET_RETRIES) {
          this.usageLimitRetries.delete(sessionId);
          action = 'stop';
          gaveUp = true;
        } else {
          if (resetAtMs == null) this.usageLimitRetries.set(sessionId, attempt + 1);
          else this.usageLimitRetries.delete(sessionId);
          resumeAtMs = computeResumeAtMs(resetAtMs, Date.now(), Math.random, attempt);
          try {
            await this.scheduleUsageLimitResume(session, agent, limit.sdk, resumeAtMs);
          } catch (err) {
            // Without a schedule the notice must not promise a resume.
            logger.warn(
              { sessionId, err: err?.message },
              'sessions: failed to schedule limit resume'
            );
            action = 'stop';
            resumeAtMs = null;
          }
        }
      }

      const status = usageLimitStatusText({
        label: limit.label,
        reason: limit.reason,
        action,
        resetAtMs,
      });
      const notice = gaveUp
        ? `${status} Gave up waiting: the reset time is unknown after ${MAX_UNKNOWN_RESET_RETRIES} retries.`
        : status;
      await this.app.service('messages').create(
        {
          session_id: sessionId,
          type: 'system',
          subtype: 'status',
          message_json: JSON.stringify({
            type: 'system',
            subtype: 'status',
            status: notice,
            usage_limit_resume_at: resumeAtMs ? new Date(resumeAtMs).toISOString() : undefined,
          }),
          ...sessionMessageIdentity(agent, { agent_sdk: limit.sdk }),
        },
        { provider: undefined, user: { id: session.user_id } }
      );
      // Patch the session so open sidebars pick up `usage_limit_resume_at` right away.
      if (resumeAtMs) await this.onActivity(session);
      return { action, resume_at: resumeAtMs ? new Date(resumeAtMs).toISOString() : null };
    } catch (err) {
      logger.warn({ sessionId, err: err?.message }, 'sessions: usage limit handling failed');
      return null;
    }
  }

  /**
   * Is the plan's session/weekly window used up for a session that must not spend paid
   * overage (`stop` / `wait`)? Providers keep serving requests on overage once a window is
   * full, so this check — before a turn starts and periodically during one — is what keeps
   * those sessions from silently spending credits. `continue` sessions are never blocked
   * here (their dollar cap is enforced by the agent's usage guard).
   *
   * Fails open: an unreadable limits lookup returns null rather than blocking the agent.
   * Not an API method (it is not listed in `methods`).
   *
   * @param {{agentConfigId?: number | null, fresh?: boolean}} [options]
   *   `fresh` always re-reads, bypassing the ~55s limits cache.
   * @returns {Promise<{label: string, sdk: string, reason: string, reset_at_ms: number | null} | null>}
   */
  async checkUsageLimitGate(sessionId, agentId, { agentConfigId = null, fresh = false } = {}) {
    try {
      const db = this.app.get('db');
      const session = await db('sessions').where({ id: sessionId }).first();
      if (!session) return null;
      const agent = agentId != null ? await getAgentById(db, agentId) : null;
      const sdk = agent?.agent_sdk;
      const plugin = sdk ? getSdkPlugin(sdk) : null;
      if (typeof plugin?.fetchSubscriptionLimits !== 'function') return null;
      const configId = agentConfigId ?? session.agent_config_id ?? null;
      const key = `${session.user_id}:${sdk}:${configId ?? ''}`;
      const fetcher = () =>
        plugin.fetchSubscriptionLimits({
          app: this.app,
          userId: session.user_id,
          agentConfigId: configId,
        });
      // Reads are cached (~55s) because a read can spawn a CLI process. A reading that is
      // close to full is re-read before it is trusted — in either direction.
      let result = await getCachedSubscriptionLimits(key, fetcher, { refresh: fresh });
      if (!fresh && nearlyFull(result)) {
        result = await getCachedSubscriptionLimits(key, fetcher, { refresh: true });
      }
      const blocking = blockingLimitWindow(result);
      if (allowsOverage(session.usage_limit_action)) {
        await this.noteOverageCrossing(session, agent, plugin.label ?? sdk, Boolean(blocking));
        return null;
      }
      if (!blocking) return null;
      return {
        label: plugin.label ?? sdk,
        sdk,
        reason: 'rejected',
        reset_at_ms: blocking.resetAtMs,
      };
    } catch (err) {
      logger.warn({ sessionId, err: err?.message }, 'sessions: usage limit check failed');
      return null;
    }
  }

  /**
   * `continue` sessions keep running past a full plan window on overage credits. Say so once,
   * when the plan is seen going from under its limit to over it while the session is live —
   * not on every check, and not for a session that starts out already over the limit.
   * In-memory (a server restart just forgets), and never throws.
   */
  async noteOverageCrossing(session, agent, label, overLimit) {
    try {
      const state = this.overageCrossings.get(session.id) ?? { sawBelow: false, notified: false };
      this.overageCrossings.set(session.id, state);
      if (!overLimit) {
        state.sawBelow = true;
        state.notified = false;
        return;
      }
      if (!state.sawBelow || state.notified) return;
      state.notified = true;
      await this.app.service('messages').create(
        {
          session_id: session.id,
          type: 'system',
          subtype: 'status',
          message_json: JSON.stringify({
            type: 'system',
            subtype: 'status',
            status: `${label} usage limit reached, continuing using overage credits.`,
          }),
          ...sessionMessageIdentity(agent, { agent_sdk: agent.agent_sdk }),
        },
        { provider: undefined, user: { id: session.user_id } }
      );
    } catch (err) {
      logger.warn({ sessionId: session.id, err: err?.message }, 'sessions: overage notice failed');
    }
  }

  /**
   * Drop the pending limit resume(s) of a session, when the user turns `wait` off.
   * Not an API method: it is not listed in `methods`.
   */
  async cancelUsageLimitResume(sessionId) {
    this.usageLimitRetries.delete(sessionId);
    return this.app
      .get('db')('queued_messages')
      .where({
        session_id: sessionId,
        kind: 'scheduled',
        message_json: buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT),
      })
      .delete();
  }

  /** One pending "continue" message per agent: a newer limit hit replaces the earlier one. */
  async scheduleUsageLimitResume(session, agent, sdk, resumeAtMs) {
    const message_json = buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT);
    await this.app
      .get('db')('queued_messages')
      .where({ session_id: session.id, agent_id: agent.id, kind: 'scheduled', message_json })
      .delete();
    await this.app.service('queued-messages').schedule(
      {
        session_id: session.id,
        message_json,
        send_at: new Date(resumeAtMs).toISOString(),
        ...sessionMessageIdentity(agent, { agent_sdk: sdk }),
      },
      { user: { id: session.user_id } }
    );
  }

  async onTurnComplete(sessionId, agentId = null) {
    // A turn that finished normally ends any run of limit hits with an unknown reset time.
    this.usageLimitRetries.delete(sessionId);
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    if (!session) return;

    let agent;
    if (agentId != null) {
      agent = await getAgentById(db, agentId);
      if (!agent || agent.session_id !== sessionId) return;
    } else {
      agent = await getPrimaryBuilderAgent(db, sessionId);
    }

    if (agent?.is_primary) {
      if (
        session.status === 'stopped' &&
        agent.status === 'stopped' &&
        !isBuilderAgentAwaitingUser(agent)
      ) {
        return;
      }
    } else if (agent && agent.status === 'stopped' && !isBuilderAgentAwaitingUser(agent)) {
      return;
    }

    if (isBuilderAgentAwaitingUser(agent)) {
      if (agent?.id != null) {
        await this.flushQueuedApprovalResponses(sessionId, agent.id);
      }
      this.emit('turn:complete', { session_id: sessionId, user_id: session.user_id });
      return;
    }

    const fresh = await db('sessions').where({ id: sessionId }).first();
    if (fresh) {
      try {
        await this.maybeAutoPushAfterTurn(fresh, agent);
      } catch (err) {
        logger.warn(
          { sessionId, err: err?.message },
          'sessions: auto-push after turn failed unexpectedly'
        );
        const errorMsg = err?.message || 'Push failed';
        const mergedPr = err?.data?.merged_pr === true;
        try {
          await this._postStatusMessage(
            sessionId,
            { user: { id: fresh.user_id } },
            mergedPr ? `Auto-push blocked: ${errorMsg}` : `Auto-push failed: ${errorMsg}`,
            {
              auto_push_failed: true,
              auto_push_error: errorMsg,
              ...(err?.data?.conflict ? { auto_push_conflict: true } : {}),
              ...(mergedPr ? { auto_push_merged_pr: true } : {}),
            },
            agent
          );
        } catch (postErr) {
          logger.warn(
            { sessionId, err: postErr?.message },
            'sessions: failed to post auto-push failure status message'
          );
        }
      }
    }

    if (agent?.id != null) {
      await this.flushNextQueuedTurn(sessionId, agent.id);
    }

    const after = await db('sessions').where({ id: sessionId }).first();
    if (after) {
      this.emit('turn:complete', { session_id: sessionId, user_id: after.user_id });
    }
  }

  /** Push and sync the PR after a builder turn when auto-push is enabled (usage already recorded). */
  async maybeAutoPushAfterTurn(session, agent) {
    if (!session?.auto_push || isGlobalSession(session) || !session.session_path) return;
    if (agent && agent.agent_type !== 'builder') return;
    if (await sessionRepoIsLocal(this.app, session)) return;
    const user = await this.app.service('users').get(session.user_id, {});
    const auth = await sessionGitAuth(this.app, session, user);
    if (auth.mode === 'github' && !auth.token) return;

    let commitsToPush;
    try {
      ({ commitsToPush } = await computeSessionGitStatus(session));
    } catch (err) {
      logger.warn(
        { sessionId: session.id, err: err?.message },
        'sessions: could not read git status for auto-push'
      );
      return;
    }
    if (commitsToPush <= 0 && !sessionNeedsPrMetadataSync(session)) return;

    await this.push(
      { id: session.id },
      {
        provider: undefined,
        user: { id: session.user_id },
        resolvedSession: session,
      }
    );
  }

  /**
   * Deliver every queued approval reply in one follow-up turn.
   * Ordinary queued chat stays queued. Each reply is stored on its own, and the agent
   * receives them together as a single prompt.
   */
  async flushQueuedApprovalResponses(sessionId, agentId) {
    if (agentId == null) return;
    const db = this.app.get('db');
    const ready = await this.prepareQueuedTurnFlush(sessionId, agentId);
    if (!ready) return;

    const rows = await db('queued_messages')
      .where({ session_id: sessionId, kind: 'turn', agent_id: agentId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');
    const approvals = rows.filter((row) => isApprovalResponseMessageJson(row.message_json));
    if (!approvals.length) return;

    const created = [];
    for (const queued of approvals) {
      const batchTurnId = created[0]?.turn_id ?? null;
      const row = await this.releaseQueuedTurn(queued, ready.agentRow, {
        skipAgentDispatch: true,
        skipTurnQueue: true,
        batchTurnId,
      });
      created.push(row);
    }

    const dispatchRow = approvalBatchDispatchRow(created);
    if (!dispatchRow || !this.app.services?.['agent-configs']) return;
    try {
      await this.app.service('agent-configs').dispatchCreatedMessage(dispatchRow);
    } catch (err) {
      logger.error(
        { err: err.message, sessionId },
        'Failed to dispatch approval replies to agent SDK'
      );
    }
  }

  /** Flush the oldest queued turn message for this session and agent. */
  async flushNextQueuedTurn(sessionId, agentId) {
    if (agentId == null) return;
    const db = this.app.get('db');
    const ready = await this.prepareQueuedTurnFlush(sessionId, agentId);
    if (!ready) return;
    const queued = await db('queued_messages')
      .where({ session_id: sessionId, kind: 'turn', agent_id: agentId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .first();
    if (!queued) return;
    await this.releaseQueuedTurn(queued, ready.agentRow);
  }

  async prepareQueuedTurnFlush(sessionId, agentId) {
    const db = this.app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    const agentRow = await db('agents').where({ id: agentId, session_id: sessionId }).first();
    if (!agentRow) return null;
    if (session) {
      await patchAgentInternal(
        this.app,
        agentRow.id,
        { active_turn_id: null },
        session.user_id
      ).catch(() => {});
    }
    return { agentRow };
  }

  async releaseQueuedTurn(
    queued,
    agentRow,
    { skipAgentDispatch = false, skipTurnQueue = false, batchTurnId = null } = {}
  ) {
    await this.app.service('queued-messages').remove(queued.id, {
      user: { id: queued.user_id },
    });
    const rowSubtype = queuedTurnRowSubtype(queued.message_json);
    const params = { user: { id: queued.user_id } };
    if (skipAgentDispatch) params._skipAgentDispatch = true;
    if (skipTurnQueue) params._skipTurnQueue = true;
    if (batchTurnId != null) params._approvalBatchTurnId = batchTurnId;
    const originQueuedId =
      queued.origin_queued_message_id != null ? queued.origin_queued_message_id : queued.id;
    return this.app.service('messages').create(
      {
        session_id: queued.session_id,
        type: 'user',
        ...(rowSubtype ? { subtype: rowSubtype } : {}),
        message_json: queued.message_json,
        agent_id: queued.agent_id ?? agentRow.id,
        agent_sdk: queued.agent_sdk,
        model: queued.model,
        ...(queued.model_params != null ? { model_params: queued.model_params } : {}),
        ...(queued.agent_config_id != null ? { agent_config_id: queued.agent_config_id } : {}),
        origin_queued_message_id: originQueuedId,
        ...(queued.notify_parent_agent_id != null
          ? { notify_parent_agent_id: queued.notify_parent_agent_id }
          : {}),
        ...(queued.parent_turn_id != null ? { parent_turn_id: queued.parent_turn_id } : {}),
      },
      params
    );
  }
}

function approvalReplyText(messageJson) {
  try {
    return extractUserTextFromUserPayload(JSON.parse(messageJson || '{}')).trim();
  } catch {
    return '';
  }
}

/** One agent prompt for a batch of approval replies. A single reply keeps its stored payload. */
function approvalBatchDispatchRow(rows) {
  const withText = [];
  for (const row of rows) {
    const text = approvalReplyText(row.message_json);
    if (text) withText.push({ row, text });
  }
  if (withText.length <= 1) return withText[0]?.row ?? rows[rows.length - 1];
  const content = withText.map((item) => item.text).join('\n\n');
  const last = withText[withText.length - 1].row;
  return {
    ...last,
    subtype: null,
    message_json: JSON.stringify({
      type: 'user',
      content,
      message: { role: 'user', content },
    }),
  };
}

function queuedTurnRowSubtype(messageJson) {
  const loopSubtype = loopUserRowSubtypeFromMessageJson(messageJson);
  if (loopSubtype) return loopSubtype;
  try {
    const parsed = JSON.parse(messageJson || '{}');
    if (isApprovalResponseMessage(parsed)) return parsed.subtype;
  } catch {
    return null;
  }
  return null;
}

async function requireOwnSession(context) {
  if (context.params.skipOwnerPatch) return context;
  const db = context.app.get('db');
  const id = context.id;
  const userId = context.params.user?.id;
  if (id == null) return context; // multi-patch, skip
  // Internal calls may patch without params.user (e.g. system status updates).
  // `requireUser` already enforces auth for external providers.
  if (!userId) return context;
  const session = await db('sessions').where({ id, user_id: userId }).first();
  if (!session) throw new NotFound('Session not found');
  context.params.ownSession = session;
  context.params.was_shared = !!session.is_shared;
  // Clear params.knex: scopeByUser set it to a SELECT builder which gets consumed
  // by _patch's UPDATE step, causing _findOrGet to return 0 rows. Ownership is
  // already verified above, so the plain id-based query in _patch is sufficient.
  delete context.params.knex;
  return context;
}

async function requireOwnResolvedSession(context) {
  const userId = context.params.user?.id;
  if (!userId || !context.params.provider) return context;
  const session = context.params.resolvedSession;
  if (!session || session.user_id !== userId) {
    throw new NotFound('Session not found');
  }
  return context;
}

function coerceIsSharedOnWrite(context) {
  if ('is_shared' in (context.data || {})) {
    context.data.is_shared = context.data.is_shared ? 1 : 0;
  }
  return context;
}

/** Turning `wait` off must also drop the resume it already scheduled. */
async function cancelResumeWhenNotWaiting(context) {
  if (!context.data || !('usage_limit_action' in context.data)) return context;
  if (context.result?.usage_limit_action === 'wait') return context;
  if (context.result?.id != null) await context.service.cancelUsageLimitResume(context.result.id);
  return context;
}

/** Validate the usage-limit policy fields `usage_limit_action` and `usage_limit` on write. */
function normalizeUsageLimitOnWrite(context) {
  // `usage_limit_spent` is server bookkeeping: a client must not reset its own budget.
  if (context.params.provider && context.data) delete context.data.usage_limit_spent;
  const error = usageLimitFieldsError(context.data || {});
  if (error) throw new BadRequest(error);
  return context;
}

async function clampAutoPushForLocalRepo(context) {
  if (!('auto_push' in context.data)) return context;
  const session = context.params.ownSession;
  if (!session) return context;
  if (isGlobalSession(session) || (await sessionRepoIsLocal(context.app, session))) {
    context.data.auto_push = false;
  }
  return context;
}

async function sessionRepoIsLocal(app, session) {
  if (!session?.repo_id) return isLocalRepo(session?.repo_full_name);
  const repo = await app.get('db')('repos').where({ id: session.repo_id }).first();
  return isLocalRepo(repo ?? session.repo_full_name);
}

async function sessionGitAuth(app, session, user) {
  const repo = session?.repo_id
    ? await app.get('db')('repos').where({ id: session.repo_id }).first()
    : null;
  return gitAuthFromRepo(repo, {
    token: getGithubToken(user),
    userId: user?.id ?? session?.user_id ?? null,
  });
}

/**
 * Lowercase alphanumeric (base36). 6 chars ≈ 2.2B combinations — on par with the
 * 8-char hex ids, easier to read in derived names. Lowercase-only because short_ids
 * are embedded in case-insensitive hostnames (preview subdomains), docker
 * container/volume names, and git branch suffixes.
 */
const SHORT_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const SHORT_ID_LENGTH = 6;
const SHORT_ID_MAX_ATTEMPTS = 10;

/** Random lowercase alphanumeric id — uniform over base36 (rejects bytes ≥ 7·36). */
export function generateSessionShortId() {
  const chars = [];
  while (chars.length < SHORT_ID_LENGTH) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < 252) chars.push(SHORT_ID_ALPHABET[byte % SHORT_ID_ALPHABET.length]);
  }
  return chars.join('');
}

async function ensureShortId(context) {
  if (context.data.short_id) return context;
  const db = context.app?.get('db');
  // short_ids persist for the DB's lifetime (archived rows keep theirs, and they are
  // embedded in pushed branch names), so a fresh id must not collide with any old one.
  // The short_id UNIQUE constraint is the last-resort guard behind these attempts.
  for (let attempt = 0; attempt < SHORT_ID_MAX_ATTEMPTS; attempt += 1) {
    const candidate = generateSessionShortId();
    const existing = db ? await db('sessions').where({ short_id: candidate }).first() : null;
    if (!existing) {
      context.data.short_id = candidate;
      return context;
    }
  }
  throw new Error('Could not generate a unique session short_id');
}

function seedLastActivityOnCreate(context) {
  if (!context.data.last_activity_at) {
    context.data.last_activity_at = new Date().toISOString();
  }
  return context;
}

function sanitizeBranchName(requestedName, fallbackBranch) {
  if (!requestedName) return fallbackBranch;
  return (
    requestedName
      .toLowerCase()
      .replace(/[^a-z0-9/_.-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || fallbackBranch
  );
}

/** Fast checks and DB fields only — worktree/git/github run in {@link provisionSessionEnvironment}. */
async function validateSessionCreate(context) {
  const createNewBranch = context.data.create_new_branch ?? true;
  context.params._createNewBranch = createNewBranch;

  if (context.data.integration_id != null) {
    const parsedId = Number(context.data.integration_id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw new BadRequest('Integration not found');
    }
    const db = context.app.get('db');
    const integration = await db('integrations').where({ id: parsedId }).first();
    if (!integration) {
      throw new BadRequest('Integration not found');
    }
    context.data.integration_id = integration.id;
    context.data.is_global = true;
    if (
      context.data.integration_context_json != null &&
      typeof context.data.integration_context_json === 'object'
    ) {
      context.data.integration_context_json = JSON.stringify(context.data.integration_context_json);
    }
  }

  const isGlobal = !!context.data.is_global || !context.data.repo_full_name;
  if (isGlobal) {
    context.data.is_global = true;
    context.data.repo_id = null;
    context.data.repo_full_name = '';
    context.data.base_branch = '';
    context.data.auto_push = false;
    context.data.status = PROVISIONING_STATUS;
    delete context.data.create_new_branch;
    delete context.data.branch_name;
    return context;
  }

  const { repo_full_name: repoFullName, base_branch: baseBranch } = context.data;

  const db = context.app.get('db');
  const repo = await db('repos').where({ full_name: repoFullName }).first();
  if (!repo) {
    throw new BadRequest(`Repository "${repoFullName}" is not registered`);
  }

  const shortId = context.data.short_id;
  const branchPrefix = context.params.user?.branch_prefix ?? '';
  const fallbackBranch = taskBranchForShortId(branchPrefix, shortId);

  if (context.data.branch_name) {
    context.params._requestedBranchName = context.data.branch_name;
    delete context.data.branch_name;
  }
  delete context.data.create_new_branch;

  context.data.repo_id = repo.id;
  context.data.status = PROVISIONING_STATUS;
  if (isLocalRepo(repo)) {
    context.data.auto_push = false;
  }

  if (!createNewBranch) {
    const workingBranch = baseBranch;
    if (!workingBranch) {
      throw new BadRequest('base_branch is required when continuing an existing branch');
    }
    context.data.remote_branch = workingBranch;
    context.data.local_branch = uniqueLocalBranch(workingBranch, shortId);
  } else if (context.params._requestedBranchName) {
    const branchName = sanitizeBranchName(context.params._requestedBranchName, fallbackBranch);
    context.data.remote_branch = branchName;
    context.data.local_branch = uniqueLocalBranch(branchName, shortId);
  }

  return context;
}

function hasInitialPrompt(prompt) {
  return typeof prompt === 'string' && prompt.trim().length > 0;
}

function loopPresetLabel(session) {
  return session.loop_id != null && session.label?.trim();
}

function defaultSessionLabelWithoutPrompt(sessionId) {
  return `New session #${sessionId}`;
}

/**
 * Generate the session label + branch name for provisioning. The user's utility
 * model (Settings → Agent) wins when configured — naming is a small job that should
 * not pay for, or depend on, the session's builder model. Without one the primary
 * builder's SDK and session model generate the completion as before. The label and
 * branch slug are derived from one shared title prompt (services/session-metadata.js).
 */
async function generateSessionMetadataForProvisioning(app, session, user) {
  const utility = await getUtilityModelService(app, user?.id);
  if (utility) {
    return completeSessionMetadata(utility.service, {
      taskPrompt: session.initial_prompt,
      userId: user?.id ?? null,
      agentConfigId: utility.agent_config_id,
      model: utility.model,
      modelParams: utility.model_params,
      shortId: session.short_id,
    });
  }
  const builderService = await getAgentServiceForSession(app, session);
  return completeSessionMetadata(builderService, {
    taskPrompt: session.initial_prompt,
    userId: user?.id ?? null,
    agentConfigId: session.agent_config_id ?? null,
    model: session.model ?? null,
    modelParams: session.model_params ?? null,
    shortId: session.short_id,
  });
}

function taskBranchForShortId(branchPrefix, shortId) {
  return `${branchPrefix}task-${shortId}`;
}

async function provisionGlobalSession(app, session, params) {
  const userParams = { provider: undefined, user: params.user };
  let sessionPath = 'repos';
  if (session.integration_id != null) {
    const workspace = await syncIntegrationSessionWorkspace(app.get('db'), {
      ...session,
      is_global: true,
    });
    sessionPath = workspace.relativePath;
  }
  const patch = {
    session_path: sessionPath,
    auto_push: false,
    is_global: true,
  };
  if (params.label) {
    patch.label = params.label;
  } else if (hasInitialPrompt(session.initial_prompt)) {
    if (loopPresetLabel(session)) {
      patch.label = session.label;
    } else {
      try {
        const result = await generateSessionMetadataForProvisioning(app, session, params.user);
        if (result.label) patch.label = result.label;
      } catch (err) {
        logger.error(err, 'Metadata generation error (non-fatal)');
      }
      if (!patch.label) patch.label = 'Global session';
    }
  } else {
    patch.label = defaultSessionLabelWithoutPrompt(session.id);
  }
  return await app.service('sessions').patch(session.id, patch, userParams);
}

async function provisionSessionEnvironment(app, session, params) {
  if (isGlobalSession(session) || !session.repo_full_name) {
    return provisionGlobalSession(app, session, params);
  }

  const { user, createNewBranch, requestedBranchName } = params;
  const continueExistingBranch = !createNewBranch;
  const { repo_full_name: repoFullName, base_branch: baseBranch, short_id: shortId } = session;
  if (!repoFullName) return session;

  const db = app.get('db');
  const token = getGithubToken(user);
  const repo = await db('repos').where({ full_name: repoFullName }).first();
  if (!repo) throw new BadRequest(`Repository "${repoFullName}" is not registered`);
  const auth = gitAuthFromRepo(repo, { token, userId: user?.id });

  const userParams = { provider: undefined, user, _skipPrMetadataTouch: true };
  let patch = {};

  if (continueExistingBranch) {
    const workingBranch = baseBranch;
    const defaultForDiff = repo.default_branch || 'main';
    let openPr = null;
    try {
      openPr = await getOpenPR(token, repoFullName, workingBranch);
    } catch (err) {
      logger.error(err, 'getOpenPR during continue-existing-branch session (non-fatal)');
    }
    const baseBranchForWorktree = openPr?.base_ref ?? defaultForDiff;

    const localBranch =
      session.local_branch || uniqueLocalBranch(workingBranch, shortId) || workingBranch;
    const { worktreePath: absoluteWorktreePath } = await createWorktree(
      repo,
      workingBranch,
      shortId,
      auth,
      { localBranch, baseBranch: baseBranchForWorktree }
    );
    await configureWorktreeGitIdentity(absoluteWorktreePath, user);
    patch = {
      session_path: path.relative(DATA_DIR, absoluteWorktreePath),
      local_branch: localBranch,
      remote_branch: workingBranch,
    };

    const presetLabel = loopPresetLabel(session);
    if (openPr) {
      Object.assign(patch, {
        base_branch: openPr.base_ref,
        pr_url: openPr.html_url,
        pr_number: openPr.number,
        pr_status: openPr.draft ? 'draft' : 'open',
        label: presetLabel ? session.label : openPr.title,
        pr_description: openPr.body == null ? null : splitPrBody(openPr.body).baguetteContent,
      });
    } else {
      patch.base_branch = defaultForDiff;
      patch.label = presetLabel ? session.label : `Continuing: ${workingBranch}`;
    }
  } else {
    const { worktreePath: absoluteWorktreePath } = await createWorktree(
      repo,
      baseBranch,
      shortId,
      auth
    );
    await configureWorktreeGitIdentity(absoluteWorktreePath, user);
    patch.session_path = path.relative(DATA_DIR, absoluteWorktreePath);

    const branchPrefix = user?.branch_prefix ?? '';
    const fallbackBranch = taskBranchForShortId(branchPrefix, shortId);
    let remoteName =
      session.remote_branch || sanitizeBranchName(requestedBranchName, fallbackBranch);
    if (params.label) {
      patch.label = params.label;
      if (!requestedBranchName && !session.remote_branch) {
        remoteName = fallbackBranch;
      }
    } else if (hasInitialPrompt(session.initial_prompt)) {
      if (loopPresetLabel(session)) {
        patch.label = session.label;
        if (!requestedBranchName && !session.remote_branch) {
          remoteName = fallbackBranch;
        }
      } else {
        try {
          const result = await generateSessionMetadataForProvisioning(app, session, user);
          if (result.label) patch.label = result.label;
          if (!requestedBranchName && !session.remote_branch) {
            remoteName = result.branchName ? `${branchPrefix}${result.branchName}` : fallbackBranch;
          }
        } catch (err) {
          logger.error(err, 'Metadata generation error (non-fatal)');
        }
      }
    } else {
      patch.label = defaultSessionLabelWithoutPrompt(session.id);
      if (!requestedBranchName && !session.remote_branch) {
        remoteName = fallbackBranch;
      }
    }
    let localBranch = session.local_branch || uniqueLocalBranch(remoteName, shortId) || remoteName;
    try {
      await execFileAsync('git', ['checkout', '-b', localBranch], {
        cwd: absoluteWorktreePath,
        stdio: 'pipe',
      });
    } catch {
      remoteName = fallbackBranch;
      localBranch = uniqueLocalBranch(fallbackBranch, shortId) || fallbackBranch;
      await execFileAsync('git', ['checkout', '-b', localBranch], {
        cwd: absoluteWorktreePath,
        stdio: 'pipe',
      });
    }
    await trySetBranchUpstream(absoluteWorktreePath, localBranch, remoteName);
    patch.local_branch = localBranch;
    patch.remote_branch = remoteName;
  }

  await throwIfProvisioningCancelled(app, session, repo);
  return await app.service('sessions').patch(session.id, patch, userParams);
}

async function throwIfProvisioningCancelled(app, session, repo) {
  const db = app.get('db');
  const row = await db('sessions').where({ id: session.id }).first();
  const cancelled =
    app.service('sessions')._provisioningAbortSessionIds.has(session.id) ||
    row?.archived_at ||
    row?.status === ARCHIVING_STATUS ||
    row?.status === ARCHIVED_STATUS;
  if (!cancelled) return;
  await removeWorktree(session, repo).catch((err) =>
    logger.warn({ err, sessionId: session.id }, 'Failed to remove worktree after setup cancel')
  );
  throw new Error('Session setup cancelled');
}

async function finalizeSessionAfterProvision(app, session, params) {
  const db = app.get('db');
  const row = await db('sessions').where({ id: session.id }).first();
  const sessionsService = app.service('sessions');
  if (
    sessionsService._provisioningAbortSessionIds.has(session.id) ||
    row?.archived_at ||
    row?.status === ARCHIVING_STATUS ||
    row?.status === ARCHIVED_STATUS
  ) {
    return session;
  }
  const enriched = await withHasWebserver(session);
  const promptContext = {
    app,
    result: enriched,
    params: {
      user: params.user,
      initialFiles: params.initialFiles,
      initialMessageMeta: params.initialMessageMeta,
    },
  };
  await persistSystemPrompt(promptContext);
  const createdInitialPrompt = hasInitialPrompt(enriched.initial_prompt);
  await createFirstMessage(promptContext);
  // When there is no initial prompt, messages sent during provisioning were queued;
  // flush the oldest now that the worktree exists. If we already created the first
  // user message from initial_prompt, wait for that turn to finish (onTurnComplete).
  if (!createdInitialPrompt) {
    const agents = await listAgentsForSession(db, session.id);
    for (const agent of agents) {
      if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') continue;
      await app.service('sessions').flushNextQueuedTurn(session.id, agent.id);
    }
  }
  const latest = await db('sessions').where({ id: session.id }).first();
  if (latest?.status === PROVISIONING_STATUS) {
    await app
      .service('sessions')
      .patch(session.id, { status: 'stopped' }, { provider: undefined, user: params.user });
  }
}

/** Direct DB update so setup failure clears `provisioning` even when Feathers patch fails. */
async function markSessionSetupFailed(app, sessionId) {
  const db = app.get('db');
  // Only a still-provisioning row may become 'failed': a user stop ('stopped') or an
  // in-flight archive ('archiving') must never be clobbered by a late setup error.
  try {
    await db('sessions')
      .where({ id: sessionId, status: PROVISIONING_STATUS })
      .update({ status: 'failed', session_path: null });
  } catch {
    await db('sessions')
      .where({ id: sessionId, status: PROVISIONING_STATUS })
      .update({ status: 'failed' });
  }
  const updated = await db('sessions').where({ id: sessionId }).first();
  if (updated) app.service('sessions').emit('patched', withoutShortId(updated));
}

/** Row still `provisioning` after the in-memory job ended — unblock archive / UI. */
async function unstickProvisioningSessionRow(app, sessionId) {
  const db = app.get('db');
  try {
    await db('sessions').where({ id: sessionId, status: PROVISIONING_STATUS }).update({
      status: 'stopped',
    });
  } catch (err) {
    logger.error({ err, sessionId }, 'Failed to unstick provisioning session status');
  }
  const updated = await db('sessions').where({ id: sessionId }).first();
  if (updated) app.service('sessions').emit('patched', withoutShortId(updated));
}

async function failSessionProvisioning(app, sessionId, user, err) {
  logger.error({ err, sessionId }, 'Session provisioning failed');
  const userParams = { provider: undefined, user };
  const message = err?.message || 'Session setup failed';
  const db = app.get('db');
  const sessionsService = app.service('sessions');
  const aborted = sessionsService._provisioningAbortSessionIds.has(sessionId);
  try {
    const session = await db('sessions').where({ id: sessionId }).first();
    if (session && !session.archived_at) {
      if (isGlobalSession(session)) {
        await removeIntegrationSessionWorkspace(session);
      } else {
        const repo = session.repo_id
          ? await db('repos').where({ id: session.repo_id }).first()
          : null;
        await removeWorktree(session, repo).catch((rmErr) =>
          logger.warn(
            { err: rmErr, sessionId },
            'Failed to remove worktree after provisioning error'
          )
        );
      }
    }
    if (session && !aborted) {
      const builder = await getPrimaryBuilderAgent(db, sessionId);
      if (builder) {
        await app.service('messages').create(
          {
            session_id: sessionId,
            type: 'system',
            subtype: 'status',
            message_json: JSON.stringify({
              type: 'system',
              subtype: 'status',
              status: `Setup failed — ${message}`,
            }),
            ...sessionMessageIdentity(builder),
          },
          userParams
        );
      }
    }
  } catch (patchErr) {
    logger.error(
      { err: patchErr, sessionId },
      'Failed to post setup failure message after provisioning error'
    );
  }
  if (aborted) {
    await unstickProvisioningSessionRow(app, sessionId);
    return;
  }
  try {
    await markSessionSetupFailed(app, sessionId);
  } catch (patchErr) {
    logger.error(
      { err: patchErr, sessionId },
      'Failed to mark session as failed after setup error'
    );
  }
}

async function scheduleSessionProvisioning(context) {
  const session = context.result;
  if (!session) return context;
  if (!session.repo_full_name && !isGlobalSession(session)) return context;

  const params = {
    user: context.params.user,
    initialFiles: context.params.initialFiles,
    initialMessageMeta: context.params.initialMessageMeta,
    // A title given up front saves the LLM call that would otherwise invent one.
    label: context.params.initialLabel,
    createNewBranch: context.params._createNewBranch ?? true,
    requestedBranchName: context.params._requestedBranchName,
  };

  const run = async () => {
    try {
      const provisioned = await provisionSessionEnvironment(context.app, session, params);
      await finalizeSessionAfterProvision(context.app, provisioned, params);
      return {
        session:
          (await context.app.get('db')('sessions').where({ id: session.id }).first()) ||
          provisioned,
      };
    } catch (err) {
      await failSessionProvisioning(context.app, session.id, params.user, err);
      return { error: err };
    }
  };

  const sessionsService = context.app.service('sessions');
  const promise = run();
  sessionsService._trackProvisioning(session.id, promise);

  // REST/socket clients return as soon as the row exists. Tests and internal
  // callers (loops) still wait so they observe the provisioned session or a thrown error.
  const waitForProvision =
    context.params.syncProvision ?? (!context.params.provider || process.env.VITEST);

  if (waitForProvision) {
    const outcome = await promise;
    if (outcome.error) throw outcome.error;
    if (outcome.session) {
      context.result = outcome.session;
      await mergeSessionAgentFields(context);
    }
  }
  return context;
}

export async function resolveSessionFromData(context) {
  if (context.params.resolvedSession) {
    return context;
  }
  // context.data may be a plain session ID or an object with an `id` field
  const sessionId = context.data?.id ?? context.data;
  if (sessionId == null || typeof sessionId === 'object') {
    throw new BadRequest('Session id is required');
  }
  const session = await context.service.get(sessionId, { user: context.params.user });
  context.params.resolvedSession = session;
  return context;
}

/** Internal identifier — derived names (branch, worktree, docker) only, never sent to clients. */
function withoutShortId(session) {
  if (!session || session.short_id == null) return session;
  const { short_id: _shortId, ...rest } = session;
  return rest;
}

async function withHasWebserver(session, { forExternalClient = false } = {}) {
  if (!session) return session;
  const resolvedPath = resolveDataDirRelativePath(session.session_path);
  const absoluteSessionPath = resolvedPath
    ? await fs.realpath(resolvedPath).catch(() => resolvedPath)
    : resolvedPath;
  const loadedConfig = session.session_path ? await loadBaguetteConfig(session.session_path) : null;
  const config = loadedConfig?.error ? null : loadedConfig;
  const previewServices =
    config && session.short_id ? getPreviewServiceDefinitions(config, session.short_id) : null;
  const hasPreview = (previewServices?.length ?? 0) > 0;
  const shaped = {
    ...session,
    absolute_session_path: absoluteSessionPath ?? null,
    preview_url: hasPreview ? getSessionPreviewUrl(session, config) : null,
    preview_services: previewServices,
    is_preview_public: hasPreview ? !!session.is_preview_public : false,
    is_preview_ip_public: hasPreview ? !!session.is_preview_ip_public : false,
    is_preview_users_public: hasPreview ? (session.is_preview_users_public ?? true) : false,
    is_global: Boolean(session.is_global),
    mcp_servers: parseMcpServersMap(session.mcp_servers),
    is_shared: Boolean(session.is_shared),
    auto_load_skills: parseAutoLoadSkillLabels(session.auto_load_skills),
    codeserver_url:
      absoluteSessionPath && !isGlobalSession(session)
        ? getCodeserverUrl(absoluteSessionPath)
        : null,
  };
  return forExternalClient ? withoutShortId(shaped) : shaped;
}

/**
 * Rows of sessions waiting out a usage limit get `usage_limit_resume_at`: the send time of
 * their pending resume message (one query for the whole page).
 */
async function attachUsageLimitResume(context) {
  const result = context.result;
  if (!result) return context;
  let sessions = [result];
  if (Array.isArray(result.data)) sessions = result.data;
  else if (Array.isArray(result)) sessions = result;
  const ids = sessions.map((s) => s.id).filter((id) => id != null);
  if (!ids.length) return context;
  const pending = await context.app
    .get('db')('queued_messages')
    .whereIn('session_id', ids)
    .where({ kind: 'scheduled', message_json: buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT) })
    .groupBy('session_id')
    .select('session_id')
    .min('send_at as send_at');
  const resumeBySession = new Map(pending.map((r) => [r.session_id, r.send_at]));
  for (const s of sessions) s.usage_limit_resume_at = resumeBySession.get(s.id) ?? null;
  return context;
}

async function addHasWebserver(context) {
  const result = context.result;
  if (!result) return context;
  const forExternalClient = !!context.params?.provider;
  const shape = (session) => withHasWebserver(session, { forExternalClient });
  if (Array.isArray(result?.data)) {
    context.result = { ...result, data: await Promise.all(result.data.map(shape)) };
  } else if (Array.isArray(result)) {
    context.result = await Promise.all(result.map(shape));
  } else {
    context.result = await shape(result);
  }
  return context;
}

async function syncSessionSettingsAfterPatch(context) {
  if (context.id != null && context.result?.agent_sdk) {
    try {
      const agent = await getAgentServiceForSession(context.app, context.result);
      if (typeof agent.syncSessionSettingsFromPatch === 'function') {
        await agent.syncSessionSettingsFromPatch(context.id, context.result);
      }
    } catch (err) {
      logger.warn(
        { sessionId: context.id, err: err.message },
        'syncSessionSettingsAfterPatch: agent service unavailable'
      );
    }
  }
  return context;
}

function extractInitialFiles(context) {
  const files = context.data.initial_files;
  if (files) {
    context.params.initialFiles = files;
    delete context.data.initial_files;
  }
  return context;
}

function serializePlugins(context) {
  const plugins = context.data.plugins;
  if (Array.isArray(plugins)) {
    context.data.plugins = JSON.stringify(plugins);
  } else if (plugins == null) {
    delete context.data.plugins;
  }
  return context;
}

function serializeAutoLoadSkills(context) {
  const { auto_load_skills: labels } = context.data;
  if (labels === null) {
    context.data.auto_load_skills = null;
    return context;
  }
  if (labels === undefined) {
    delete context.data.auto_load_skills;
    return context;
  }
  if (!Array.isArray(labels)) {
    throw new BadRequest('auto_load_skills must be an array of skill labels');
  }
  context.data.auto_load_skills = serializeAutoLoadSkillLabels(labels);
  return context;
}

async function snapshotMcpServers(context) {
  const userId = context.params.user?.id ?? context.data.user_id;
  const db = context.app.get('db');
  if (context.method === 'patch') {
    if (context.data.mcp_servers === undefined) return context;
    const existing = await db('sessions').where({ id: context.id }).first();
    context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
      override: context.data.mcp_servers,
      existing: existing?.mcp_servers,
    });
    return context;
  }
  const requestedLock = context.data.mcp_servers_locked === true;
  delete context.data.mcp_servers_locked;
  context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
    override: context.data.mcp_servers,
    locked: requestedLock && !context.params.provider,
  });
  return context;
}

function normalizeModelFields(context) {
  for (const key of ['model_params', 'review_model_params']) {
    if (context.data[key] !== undefined) {
      context.data[key] = stringifyModelParamsForStorage(context.data[key]);
    }
  }
  const { model } = context.data;
  if (!model) return context;
  // Handle legacy JSON-encoded cursor model field: {"id": "...", "params": [...]}
  try {
    const parsed = JSON.parse(model);
    if (parsed?.id) {
      context.data.model = parsed.id;
      if (parsed.params?.length) {
        context.data.model_params = stringifyModelParamsForStorage(parsed.params);
      }
    }
  } catch {
    /* plain string, no-op */
  }
  return context;
}

function builderAgentSessionFields() {
  return ['agent_config_id', 'agent_sdk', 'model', 'model_params', ...storedSessionIdColumns()];
}
const REVIEWER_AGENT_SESSION_FIELDS = [
  'review_agent_config_id',
  'review_agent_sdk',
  'review_model',
  'review_model_params',
];
const REVIEW_SESSION_FIELD_TO_AGENT = {
  review_agent_config_id: 'agent_config_id',
  review_agent_sdk: 'agent_sdk',
  review_model: 'model',
  review_model_params: 'model_params',
};

async function stashBuilderAgentFieldsOnCreate(context) {
  const builderStash = {};
  for (const key of builderAgentSessionFields()) {
    if (context.data[key] !== undefined) {
      builderStash[key] = context.data[key];
      delete context.data[key];
    }
  }
  context.params.primaryBuilderFields = builderStash;

  for (const key of REVIEWER_AGENT_SESSION_FIELDS) {
    delete context.data[key];
  }
  return context;
}

async function insertPrimaryBuilderAfterCreate(context) {
  const session = context.result;
  if (!session?.id) return context;
  const db = context.app.get('db');
  const existing = await getPrimaryBuilderAgent(db, session.id);
  if (existing) return context;
  const fields = context.params.primaryBuilderFields ?? {};
  await insertPrimaryBuilderAgent(db, session.id, {
    agent_config_id: fields.agent_config_id ?? null,
    agent_sdk: fields.agent_sdk ?? null,
    model: fields.model ?? null,
    model_params: fields.model_params ?? null,
    status: 'stopped',
  });
  return context;
}

async function mergeSessionAgentFields(context) {
  const attach = async (session) => {
    if (!session?.id) return session;
    const db = context.app.get('db');
    const builder = await getPrimaryBuilderAgent(db, session.id);
    const reviewer = await getReviewerAgent(db, session.id);
    const agentRows = await listAgentsForSession(db, session.id);
    const agentCosts = await listAgentCostsForSession(db, session.id);
    const out = { ...session };
    // Sidebar agent tree: provider icon, model label, cost, nesting, relative time.
    out.agents = agentRows.map((a) => ({
      id: a.id,
      ref: a.ref,
      name: a.name,
      agent_type: a.agent_type,
      status: a.status,
      is_primary: a.is_primary,
      agent_config_id: a.agent_config_id,
      agent_sdk: a.agent_sdk,
      model: a.model,
      cost_usd: agentCosts.get(a.id) ?? null,
      parent_agent_id: a.parent_agent_id,
      updated_at: a.updated_at,
    }));
    if (builder) {
      out.agent_config_id = builder.agent_config_id;
      out.agent_sdk = builder.agent_sdk;
      out.model = builder.model;
      out.model_params = builder.model_params;
      for (const col of storedSessionIdColumns()) {
        out[col] = builder[col] ?? null;
      }
      out.builder_agent_id = builder.id;
    }
    if (reviewer) {
      out.review_agent_config_id = reviewer.agent_config_id;
      out.review_agent_sdk = reviewer.agent_sdk;
      out.review_model = reviewer.model;
      out.review_model_params = reviewer.model_params;
      out.review_status = reviewer.status;
      out.reviewer_agent_id = reviewer.id;
    }
    return out;
  };
  const result = context.result;
  if (!result) return context;
  if (Array.isArray(result?.data)) {
    context.result = { ...result, data: await Promise.all(result.data.map(attach)) };
  } else if (Array.isArray(result)) {
    context.result = await Promise.all(result.map(attach));
  } else {
    context.result = await attach(result);
  }
  return context;
}

async function redirectAgentFieldsOnSessionPatch(context) {
  if (context.method !== 'patch' || context.id == null || !context.data) return context;
  const userId = context.params.user?.id;
  if (!userId) return context;
  const db = context.app.get('db');
  const sessionId = context.id;
  const builderPatch = {};
  for (const key of builderAgentSessionFields()) {
    if (context.data[key] !== undefined) {
      builderPatch[key] = context.data[key];
      delete context.data[key];
    }
  }
  const reviewerPatch = {};
  for (const key of REVIEWER_AGENT_SESSION_FIELDS) {
    if (context.data[key] !== undefined) {
      reviewerPatch[REVIEW_SESSION_FIELD_TO_AGENT[key]] = context.data[key];
      delete context.data[key];
    }
  }
  if (Object.keys(builderPatch).length) {
    const builder = await getPrimaryBuilderAgent(db, sessionId);
    if (builder) {
      if (builderPatch.agent_config_id != null && builderPatch.agent_config_id !== '') {
        const config = await loadOwnedAgentConfig(db, Number(builderPatch.agent_config_id), userId);
        builderPatch.agent_sdk = config.sdk;
      }
      const prevSdk = builder.agent_sdk || 'claude';
      const nextSdk = builderPatch.agent_sdk ?? prevSdk;
      if (nextSdk !== prevSdk) {
        for (const col of storedSessionIdColumns()) {
          builderPatch[col] = null;
        }
      }
      await patchAgentInternal(context.app, builder.id, builderPatch, userId);
    }
  }
  if (Object.keys(reviewerPatch).length) {
    let reviewer = await getReviewerAgent(db, sessionId);
    if (!reviewer) {
      const builder = await getPrimaryBuilderAgent(db, sessionId);
      reviewer = await ensureReviewerAgentRow(db, sessionId, {
        agent_config_id: builder?.agent_config_id ?? null,
        agent_sdk: builder?.agent_sdk ?? null,
        model: builder?.model ?? null,
        model_params: builder?.model_params ?? null,
      });
    }
    if (reviewerPatch.agent_config_id != null && reviewerPatch.agent_config_id !== '') {
      const config = await loadOwnedAgentConfig(db, Number(reviewerPatch.agent_config_id), userId);
      reviewerPatch.agent_sdk = config.sdk;
    }
    await patchAgentInternal(context.app, reviewer.id, reviewerPatch, userId);
  }
  const redirectedAgentOnly =
    (Object.keys(builderPatch).length > 0 || Object.keys(reviewerPatch).length > 0) &&
    Object.keys(context.data).length === 0;
  if (redirectedAgentOnly) {
    context.result = await context.service.get(sessionId, context.params);
  }
  return context;
}

export function registerSessionsService(app, path = 'sessions') {
  const options = {
    Model: app.get('db'),
    name: 'sessions',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  app.use(path, new SessionsService(options), {
    events: [
      'app:error',
      'push:request',
      'push:start',
      'push:complete',
      'turn:start',
      'turn:complete',
    ],
    methods: [
      'find',
      'get',
      'create',
      'patch',
      'remove',
      'stop',
      'commands',
      'recipes',
      'baguetteYaml',
      'diff',
      'changedFiles',
      'sessionGitStatus',
      'sessionUsage',
      'sessionSlack',
      'setSlackAllowedUsers',
      'branchCommits',
      'shas',
      'createDefaultBuilderMessage',
      'merge',
      'setPrDraft',
      'push',
      'pull',
      'recordGitPushApprovalOutcome',
      'resolveMcpActionApproval',
      'respondCreateSessionApproval',
      'respondRequestMcpServerApproval',
      'archive',
      'restore',
      'getPrDetails',
      'getDescription',
      'previewStatus',
      'startPreviewService',
    ],
  });
  app.service(path).hooks(sessionsHooks);
}

function sqliteBool(value) {
  if (queryFlagEnabled(value)) return 1;
  if (queryFlagDisabled(value)) return 0;
  return value;
}

/** Pull list-only flags off the query so they are not treated as session columns. */
function sanitizeSessionFindQuery(context) {
  if (context.method !== 'find') return context;
  const query = context.params.query || {};
  const filters = {};
  for (const key of SESSION_LIST_QUERY_FLAGS) {
    if (key in query) {
      filters[key] = query[key];
      delete query[key];
    }
  }
  if ('is_global' in query) query.is_global = sqliteBool(query.is_global);
  if ('integration_id' in query && query.integration_id != null && query.integration_id !== '') {
    const num = Number(query.integration_id);
    if (Number.isInteger(num)) {
      query.integration_id = num;
    }
  }
  context.params.sessionListFilters = filters;
  return context;
}

function applySessionListFilters(context) {
  const filters = context.params.sessionListFilters || {};
  const query = context.params.query || {};
  const knex = context.params.knex ?? context.service.createQuery(context.params);
  if (queryFlagDisabled(filters.include_archived)) {
    knex.whereNull('archived_at');
  }
  if (queryFlagDisabled(filters.include_loop_runs)) {
    knex.whereNull('loop_id');
  }
  if (filters.q?.trim()) {
    const term = `%${filters.q.trim()}%`;
    knex.where(function sessionLabelOrPromptSearch() {
      this.where('sessions.label', 'like', term).orWhere('sessions.initial_prompt', 'like', term);
    });
  }
  if (queryFlagEnabled(filters.all_sessions)) {
    const userId = context.params.user?.id;
    const listScope = context.params.listScope ?? filters.list_scope ?? query.list_scope;
    if (normalizeListScope(listScope) !== LIST_SCOPE_SHARED) {
      knex.whereNull('integration_id');
    }
    knex.where(function hideOptedOutRepos() {
      this.where('is_global', 1).orWhereNotExists(function () {
        const sub = this.select(1)
          .from('user_repos')
          .whereRaw('user_repos.repo_id = sessions.repo_id')
          .andWhere('user_repos.show_in_all_sessions', 0);
        if (userId != null) sub.andWhere('user_repos.user_id', userId);
      });
    });
  }
  context.params.knex = knex;
  return context;
}

function applyGroupSort(context) {
  if (!context.params.knex) return context;
  // Dashboard list uses a fixed sort; callers that pass $sort own ordering (e.g. last-created lookup).
  if (context.params.query?.$sort != null) return context;
  context.params.knex = context.params.knex
    .orderByRaw('CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END ASC')
    .orderBy('last_activity_at', 'desc');
  return context;
}

const sessionsHooks = {
  before: {
    all: [requireUser, sanitizeSessionFindQuery],
    find: [takeListScope, scopeByOwnerOrShared, applySessionListFilters, applyGroupSort],
    get: [scopeByOwnerOrShared],
    create: [
      scopeByUser,
      coerceIsSharedOnWrite,
      applyUserDefaultUsageLimitsOnCreate,
      normalizeUsageLimitOnWrite,
      ensureShortId,
      seedLastActivityOnCreate,
      validateSessionCreate,
      assertAgentConfigOnCreate,
      serializePlugins,
      applyUserDefaultAutoLoadSkillsOnCreate,
      serializeAutoLoadSkills,
      snapshotMcpServers,
      extractInitialFiles,
      normalizeModelFields,
      stashBuilderAgentFieldsOnCreate,
    ],
    patch: [
      handleSessionLastViewedPatch,
      requireOwnSession,
      coerceIsSharedOnWrite,
      normalizeUsageLimitOnWrite,
      clampAutoPushForLocalRepo,
      touchPrMetadataUpdatedAtOnPatch,
      redirectAgentFieldsOnSessionPatch,
      serializeAutoLoadSkills,
      snapshotMcpServers,
      normalizeModelFields,
    ],
    stop: [resolveSessionFromData],
    commands: [resolveSessionFromData],
    recipes: [resolveSessionFromData],
    baguetteYaml: [resolveSessionFromData],
    diff: [resolveSessionFromData],
    changedFiles: [resolveSessionFromData],
    sessionGitStatus: [resolveSessionFromData],
    sessionUsage: [resolveSessionFromData],
    sessionSlack: [resolveSessionFromData],
    setSlackAllowedUsers: [resolveSessionFromData],
    branchCommits: [resolveSessionFromData],
    shas: [resolveSessionFromData],
    createDefaultBuilderMessage: [
      normalizeCreateDefaultBuilderMessageData,
      schemaHooks.validateData(createDefaultBuilderMessageDataValidator),
      resolveSessionFromData,
    ],
    merge: [resolveSessionFromData, requireOwnResolvedSession],
    setPrDraft: [resolveSessionFromData, requireOwnResolvedSession],
    push: [resolveSessionFromData, requireOwnResolvedSession],
    pull: [resolveSessionFromData, requireOwnResolvedSession],
    recordGitPushApprovalOutcome: [resolveSessionFromData, requireOwnResolvedSession],
    resolveMcpActionApproval: [resolveSessionFromData, requireOwnResolvedSession],
    respondCreateSessionApproval: [resolveSessionFromData, requireOwnResolvedSession],
    respondRequestMcpServerApproval: [resolveSessionFromData, requireOwnResolvedSession],
    archive: [resolveSessionFromData, requireOwnResolvedSession],
    restore: [resolveSessionFromData, requireOwnResolvedSession],
    getPrDetails: [resolveSessionFromData],
    previewStatus: [resolveSessionFromData],
    startPreviewService: [resolveSessionFromData, requireOwnResolvedSession],
  },
  after: {
    find: [
      attachOwners,
      attachViewerLastViewed,
      mergeSessionAgentFields,
      attachUsageLimitResume,
      addHasWebserver,
    ],
    get: [
      attachOwners,
      attachViewerLastViewed,
      refreshPrStatusAfterGet,
      mergeSessionAgentFields,
      attachUsageLimitResume,
      addHasWebserver,
    ],
    create: [
      attachOwners,
      insertPrimaryBuilderAfterCreate,
      mergeSessionAgentFields,
      scheduleSessionProvisioning,
      addHasWebserver,
    ],
    patch: [
      attachOwners,
      attachViewerLastViewed,
      mergeSessionAgentFields,
      syncSessionSettingsAfterPatch,
      cancelResumeWhenNotWaiting,
      attachUsageLimitResume,
      addHasWebserver,
      stampWasShared,
      syncTelegramTopicTitleAfterPatch,
    ],
  },
};

function syncTelegramTopicTitleAfterPatch(context) {
  if (context.data?.label === undefined) return context;
  const session = context.result;
  if (!session?.integration_id || !session?.label) return context;
  void syncTelegramTopicTitle(context.app, session).catch(() => {});
  return context;
}

function refreshPrStatusInBackground(app, session) {
  if (
    !session?.pr_number ||
    storedPrStatusSkipsGithubRefresh(session.pr_status, { treatStoredClosedAsTerminal: false })
  ) {
    return;
  }
  app
    .service('users')
    .get(session.user_id, {})
    .then((user) => resolveSessionPrStatus(app, session, user))
    .catch(() => {});
}

async function refreshPrStatusAfterGet(context) {
  refreshPrStatusInBackground(context.app, context.result);
  return context;
}

async function persistSystemPrompt(context) {
  const session = context.result;
  if (!session) return context;
  if (!session.repo_full_name && !isGlobalSession(session)) return context;

  const promptAppend = await buildSystemPromptAppend(session, {
    db: context.app.get('db'),
    app: context.app,
  });

  if (!promptAppend) return context;

  const builder = await getPrimaryBuilderAgent(context.app.get('db'), session.id);
  if (!builder) return context;
  await context.app.service('messages').create(
    {
      session_id: session.id,
      type: 'system',
      subtype: 'prompt',
      message_json: JSON.stringify({
        type: 'system',
        subtype: 'prompt',
        content: promptAppend,
      }),
      ...sessionMessageIdentity(builder),
    },
    { provider: undefined, user: context.params.user }
  );
  return context;
}

async function createFirstMessage(context) {
  const session = context.result;
  const initialPrompt = session.initial_prompt;
  if (!hasInitialPrompt(initialPrompt)) return context;
  const initialFiles = context.params.initialFiles;
  const builder = await getPrimaryBuilderAgent(context.app.get('db'), session.id);
  if (!builder) return context;

  let messageJson;
  let subtype = null;
  if (session.loop_id && !initialFiles?.length) {
    const db = context.app.get('db');
    const loop = await db('loops').where({ id: session.loop_id }).first();
    messageJson = buildLoopUserMessageJson(initialPrompt, {
      title: loop?.name?.trim() || 'Loop run',
    });
    subtype = 'loop';
  } else {
    const content = initialFiles?.length
      ? [{ type: 'text', text: initialPrompt }, ...initialFiles]
      : initialPrompt;
    messageJson = JSON.stringify({
      type: 'user',
      // Where the prompt came from (e.g. Slack), for the chat to show.
      ...context.params.initialMessageMeta,
      message: { role: 'user', content },
    });
  }

  await context.app.service('messages').create(
    {
      session_id: session.id,
      type: 'user',
      force: true,
      subtype,
      message_json: messageJson,
      ...sessionMessageIdentity(builder),
    },
    { user: context.params.user }
  );
  return context;
}
