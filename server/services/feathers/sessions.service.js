import { KnexService } from '@feathersjs/knex';
import { DEFAULT_PAGINATE } from '../../config.js';
import {
  buildTaskEnv,
  getInterpolateOptsForSession,
  interpolateTaskCommand,
  interpolateTaskConfigValue,
} from '../session-env.js';
import { registerSessionHooks } from '../sessions/session-hooks.js';
import {
  registerActivityMessageListeners as run_registerActivityMessageListeners,
  _bumpLastActivityOnMessageCreated as run__bumpLastActivityOnMessageCreated,
  onActivity as run_onActivity,
} from '../sessions/session-activity.js';
import {
  _trackProvisioning as run__trackProvisioning,
  _awaitProvisioning as run__awaitProvisioning,
  _getSessionRow as run__getSessionRow,
} from '../sessions/session-lifecycle.js';
import {
  restartInterruptedSessions as run_restartInterruptedSessions,
  _restartInterruptedSession as run__restartInterruptedSession,
  _abandonUnfinishedProvisioning as run__abandonUnfinishedProvisioning,
  _repairArchivedSessionStatus as run__repairArchivedSessionStatus,
  _listStaleChildAgents as run__listStaleChildAgents,
  _childAgentResumable as run__childAgentResumable,
  _childRestartNote as run__childRestartNote,
  _settleStaleChildAgents as run__settleStaleChildAgents,
  _stopChildAgent as run__stopChildAgent,
  _restartChildAgent as run__restartChildAgent,
  _completeInterruptedArchives as run__completeInterruptedArchives,
  _stopInterruptedSession as run__stopInterruptedSession,
  _forceStopPrimaryBuilder as run__forceStopPrimaryBuilder,
  _postStatusMessage as run__postStatusMessage,
  _resumeInterruptedReviews as run__resumeInterruptedReviews,
} from '../sessions/session-recovery.js';
import {
  removeByRepoId as run_removeByRepoId,
  archive as run_archive,
  _maybeCloseDraftPrOnArchive as run__maybeCloseDraftPrOnArchive,
  _runCleanupAndFinalize as run__runCleanupAndFinalize,
  _removeSlackFiles as run__removeSlackFiles,
  _finalizeRemoval as run__finalizeRemoval,
  _deleteStrongLoopsTiedToSession as run__deleteStrongLoopsTiedToSession,
  _stopAllBuilderAgents as run__stopAllBuilderAgents,
  _stopReviewer as run__stopReviewer,
  stop as run_stop,
  restore as run_restore,
  remove as run_remove,
} from '../sessions/session-archive.js';
import {
  commands as run_commands,
  recipes as run_recipes,
  baguetteYaml as run_baguetteYaml,
} from '../sessions/session-config.js';
import {
  previewStatus as run_previewStatus,
  _previewServiceProxyKey as run__previewServiceProxyKey,
  _attachPreviewServiceToDevProxy as run__attachPreviewServiceToDevProxy,
  startPreviewService as run_startPreviewService,
} from '../sessions/session-preview.js';
import {
  diff as run_diff,
  changedFiles as run_changedFiles,
  sessionGitStatus as run_sessionGitStatus,
  branchCommits as run_branchCommits,
  shas as run_shas,
  merge as run_merge,
  setPrDraft as run_setPrDraft,
  pull as run_pull,
  push as run_push,
  recordGitPushApprovalOutcome as run_recordGitPushApprovalOutcome,
  resolvePrImagePlaceholders as run_resolvePrImagePlaceholders,
  getPrDetails as run_getPrDetails,
  getDescription as run_getDescription,
} from '../sessions/session-git-pr.js';
import { sessionUsage as run_sessionUsage } from '../sessions/session-usage.js';
import {
  sessionSlack as run_sessionSlack,
  setSlackAllowedUsers as run_setSlackAllowedUsers,
} from '../sessions/session-slack.js';
import { createDefaultBuilderMessage as run_createDefaultBuilderMessage } from '../sessions/session-default-message.js';
import {
  resolveMcpActionApproval as run_resolveMcpActionApproval,
  respondCreateSessionApproval as run_respondCreateSessionApproval,
  respondRequestMcpServerApproval as run_respondRequestMcpServerApproval,
} from '../sessions/session-approvals.js';
import {
  onMessageCreated as run_onMessageCreated,
  onReviewerMessageCreated as run_onReviewerMessageCreated,
  insertUsageRow as run_insertUsageRow,
  resetUsageTotals as run_resetUsageTotals,
  onTurnStart as run_onTurnStart,
  onUsageLimit as run_onUsageLimit,
  checkUsageLimitGate as run_checkUsageLimitGate,
  noteOverageCrossing as run_noteOverageCrossing,
  cancelUsageLimitResume as run_cancelUsageLimitResume,
  scheduleUsageLimitResume as run_scheduleUsageLimitResume,
  onTurnComplete as run_onTurnComplete,
  maybeAutoPushAfterTurn as run_maybeAutoPushAfterTurn,
  flushQueuedApprovalResponses as run_flushQueuedApprovalResponses,
  flushNextQueuedTurn as run_flushNextQueuedTurn,
  prepareQueuedTurnFlush as run_prepareQueuedTurnFlush,
  releaseQueuedTurn as run_releaseQueuedTurn,
} from '../sessions/session-turn-coordinator.js';
export { generateSessionShortId, resolveSessionFromData } from '../sessions/session-hooks.js';

/**
 * Sessions service (table: sessions). All methods restricted to params.user's sessions.
 * Domain behavior lives under server/services/sessions/; this class is the Feathers shell.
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

  registerActivityMessageListeners(...args) {
    return run_registerActivityMessageListeners(this, ...args);
  }

  _bumpLastActivityOnMessageCreated(...args) {
    return run__bumpLastActivityOnMessageCreated(this, ...args);
  }

  async onActivity(...args) {
    return run_onActivity(this, ...args);
  }

  _trackProvisioning(...args) {
    return run__trackProvisioning(this, ...args);
  }

  async _awaitProvisioning(...args) {
    return run__awaitProvisioning(this, ...args);
  }

  async _getSessionRow(...args) {
    return run__getSessionRow(this, ...args);
  }

  async restartInterruptedSessions(...args) {
    return run_restartInterruptedSessions(this, ...args);
  }

  async _restartInterruptedSession(...args) {
    return run__restartInterruptedSession(this, ...args);
  }

  async _abandonUnfinishedProvisioning(...args) {
    return run__abandonUnfinishedProvisioning(this, ...args);
  }

  async _repairArchivedSessionStatus(...args) {
    return run__repairArchivedSessionStatus(this, ...args);
  }

  async _listStaleChildAgents(...args) {
    return run__listStaleChildAgents(this, ...args);
  }

  async _childAgentResumable(...args) {
    return run__childAgentResumable(this, ...args);
  }

  async _childRestartNote(...args) {
    return run__childRestartNote(this, ...args);
  }

  async _settleStaleChildAgents(...args) {
    return run__settleStaleChildAgents(this, ...args);
  }

  async _stopChildAgent(...args) {
    return run__stopChildAgent(this, ...args);
  }

  async _restartChildAgent(...args) {
    return run__restartChildAgent(this, ...args);
  }

  async _completeInterruptedArchives(...args) {
    return run__completeInterruptedArchives(this, ...args);
  }

  async _stopInterruptedSession(...args) {
    return run__stopInterruptedSession(this, ...args);
  }

  async _forceStopPrimaryBuilder(...args) {
    return run__forceStopPrimaryBuilder(this, ...args);
  }

  async _postStatusMessage(...args) {
    return run__postStatusMessage(this, ...args);
  }

  async removeByRepoId(...args) {
    return run_removeByRepoId(this, ...args);
  }

  async archive(...args) {
    return run_archive(this, ...args);
  }

  async _maybeCloseDraftPrOnArchive(...args) {
    return run__maybeCloseDraftPrOnArchive(this, ...args);
  }

  async _runCleanupAndFinalize(...args) {
    return run__runCleanupAndFinalize(this, ...args);
  }

  async _removeSlackFiles(...args) {
    return run__removeSlackFiles(this, ...args);
  }

  async _finalizeRemoval(...args) {
    return run__finalizeRemoval(this, ...args);
  }

  async _deleteStrongLoopsTiedToSession(...args) {
    return run__deleteStrongLoopsTiedToSession(this, ...args);
  }

  async _stopAllBuilderAgents(...args) {
    return run__stopAllBuilderAgents(this, ...args);
  }

  async _stopReviewer(...args) {
    return run__stopReviewer(this, ...args);
  }

  async _resumeInterruptedReviews(...args) {
    return run__resumeInterruptedReviews(this, ...args);
  }

  async stop(...args) {
    return run_stop(this, ...args);
  }

  async commands(...args) {
    return run_commands(this, ...args);
  }

  async recipes(...args) {
    return run_recipes(this, ...args);
  }

  async baguetteYaml(...args) {
    return run_baguetteYaml(this, ...args);
  }

  async previewStatus(...args) {
    return run_previewStatus(this, ...args);
  }

  _previewServiceProxyKey(...args) {
    return run__previewServiceProxyKey(this, ...args);
  }

  _attachPreviewServiceToDevProxy(...args) {
    return run__attachPreviewServiceToDevProxy(this, ...args);
  }

  async startPreviewService(...args) {
    return run_startPreviewService(this, ...args);
  }

  async diff(...args) {
    return run_diff(this, ...args);
  }

  async changedFiles(...args) {
    return run_changedFiles(this, ...args);
  }

  async sessionGitStatus(...args) {
    return run_sessionGitStatus(this, ...args);
  }

  async sessionUsage(...args) {
    return run_sessionUsage(this, ...args);
  }

  async sessionSlack(...args) {
    return run_sessionSlack(this, ...args);
  }

  async setSlackAllowedUsers(...args) {
    return run_setSlackAllowedUsers(this, ...args);
  }

  async branchCommits(...args) {
    return run_branchCommits(this, ...args);
  }

  async shas(...args) {
    return run_shas(this, ...args);
  }

  async createDefaultBuilderMessage(...args) {
    return run_createDefaultBuilderMessage(this, ...args);
  }

  async merge(...args) {
    return run_merge(this, ...args);
  }

  async setPrDraft(...args) {
    return run_setPrDraft(this, ...args);
  }

  async pull(...args) {
    return run_pull(this, ...args);
  }

  async push(...args) {
    return run_push(this, ...args);
  }

  async recordGitPushApprovalOutcome(...args) {
    return run_recordGitPushApprovalOutcome(this, ...args);
  }

  async resolveMcpActionApproval(...args) {
    return run_resolveMcpActionApproval(this, ...args);
  }

  async respondCreateSessionApproval(...args) {
    return run_respondCreateSessionApproval(this, ...args);
  }

  async respondRequestMcpServerApproval(...args) {
    return run_respondRequestMcpServerApproval(this, ...args);
  }

  async resolvePrImagePlaceholders(...args) {
    return run_resolvePrImagePlaceholders(this, ...args);
  }

  async getPrDetails(...args) {
    return run_getPrDetails(this, ...args);
  }

  async getDescription(...args) {
    return run_getDescription(this, ...args);
  }

  async restore(...args) {
    return run_restore(this, ...args);
  }

  async remove(...args) {
    return run_remove(this, ...args);
  }

  async onMessageCreated(...args) {
    return run_onMessageCreated(this, ...args);
  }

  async onReviewerMessageCreated(...args) {
    return run_onReviewerMessageCreated(this, ...args);
  }

  async insertUsageRow(...args) {
    return run_insertUsageRow(this, ...args);
  }

  resetUsageTotals(...args) {
    return run_resetUsageTotals(this, ...args);
  }

  async onTurnStart(...args) {
    return run_onTurnStart(this, ...args);
  }

  async onUsageLimit(...args) {
    return run_onUsageLimit(this, ...args);
  }

  async checkUsageLimitGate(...args) {
    return run_checkUsageLimitGate(this, ...args);
  }

  async noteOverageCrossing(...args) {
    return run_noteOverageCrossing(this, ...args);
  }

  async cancelUsageLimitResume(...args) {
    return run_cancelUsageLimitResume(this, ...args);
  }

  async scheduleUsageLimitResume(...args) {
    return run_scheduleUsageLimitResume(this, ...args);
  }

  async onTurnComplete(...args) {
    return run_onTurnComplete(this, ...args);
  }

  async maybeAutoPushAfterTurn(...args) {
    return run_maybeAutoPushAfterTurn(this, ...args);
  }

  async flushQueuedApprovalResponses(...args) {
    return run_flushQueuedApprovalResponses(this, ...args);
  }

  async flushNextQueuedTurn(...args) {
    return run_flushNextQueuedTurn(this, ...args);
  }

  async prepareQueuedTurnFlush(...args) {
    return run_prepareQueuedTurnFlush(this, ...args);
  }

  async releaseQueuedTurn(...args) {
    return run_releaseQueuedTurn(this, ...args);
  }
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
      'budget:alert',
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
  registerSessionHooks(app.service(path));
}
