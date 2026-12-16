import { sessionRepoIsLocal } from './session-repo.js';
import { PROVISIONING_STATUS } from './session-status.js';
import { sanitizeBranchName, taskBranchForShortId } from './session-branch.js';
import {
  extractInitialFiles,
  insertPrimaryBuilderAfterCreate,
  mergeSessionAgentFields,
  normalizeModelFields,
  redirectAgentFieldsOnSessionPatch,
  serializeAutoLoadSkills,
  serializePlugins,
  snapshotMcpServers,
  stashBuilderAgentFieldsOnCreate,
  syncSessionSettingsAfterPatch,
} from './session-agent-fields.js';
import { addHasWebserver } from './session-preview.js';
import { scheduleSessionProvisioning } from './session-lifecycle.js';
import crypto from 'crypto';

import { NotFound, BadRequest } from 'feathers/errors';

import { syncTelegramTopicTitle } from '../telegram-turn-fallback.js';

import { uniqueLocalBranch } from '../github.js';

import { only, requireUser, scopeByUser, requireOwnRecord } from '../feathers/hooks.js';

import {
  attachOwners,
  attachViewerLastViewed,
  handleSessionLastViewedPatch,
  scopeByOwnerOrShared,
  stampWasShared,
  takeListScope,
} from '../feathers/shared-access.js';

import { assertAgentConfigOnCreate } from '../agent-config-resolver.js';
import { isGlobalSession } from '../../../shared/session-scope.js';

import { LIST_SCOPE_SHARED, normalizeListScope } from '../../../shared/session-sharing.js';

import { isLocalRepo } from '../../../shared/repo-origin.js';

import { touchPrMetadataUpdatedAtOnPatch } from '../session-git-status.js';

import { resolveSessionPrStatus, storedPrStatusSkipsGithubRefresh } from '../session-pr-status.js';

import { applyUserDefaultAutoLoadSkillsOnCreate } from '../skill-resolution.js';

import {
  usageLimitFieldsError,
  applyUserDefaultUsageLimitsOnCreate,
  USAGE_LIMIT_RESUME_PROMPT,
} from '../../lib/usage-limit.js';
import { coerceOptionalPositiveUsd } from '../spend-budget.js';

import { buildUserTurnMessageJson } from '../feathers/message-create-fields.js';

import { hooks as schemaHooks } from '@feathersjs/schema';
import { createDefaultBuilderMessageDataValidator } from '../feathers/schemas/create-default-builder-message.schema.js';
import { normalizeCreateDefaultBuilderMessageData } from '../feathers/hooks/normalize-create-default-builder-message.js';
import {
  queryFlagDisabled,
  queryFlagEnabled,
  SESSION_LIST_QUERY_FLAGS,
} from '../../../shared/session-list-query.js';

const requireOwnedSessionRecord = requireOwnRecord({
  table: 'sessions',
  notFoundMessage: 'Session not found',
  stashParam: 'ownSession',
  allowInternal: false,
});

async function requireOwnSession(context) {
  if (context.params.skipOwnerPatch) return context;
  const id = context.id;
  const userId = context.params.user?.id;
  if (id == null) return context; // multi-patch, skip
  // Internal calls may patch without params.user (e.g. system status updates).
  // `requireUser` already enforces auth for external providers.
  if (!userId) return context;
  await requireOwnedSessionRecord(context);
  context.params.was_shared = !!context.params.ownSession.is_shared;
  // requireOwnRecord cleared params.knex so _patch's _findOrGet is not stuck on
  // the SELECT builder scopeByUser left behind.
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

function normalizeMaxBudgetOnWrite(context) {
  if (!context.data || !('max_budget_usd' in context.data)) return context;
  const parsed = coerceOptionalPositiveUsd(context.data.max_budget_usd, 'max_budget_usd');
  if (parsed.error) throw new BadRequest(parsed.error);
  if (!parsed.skip) context.data.max_budget_usd = parsed.value;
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

/**
 * Lowercase alphanumeric (base36). 6 chars ≈ 2.2B combinations — on par with the
 * 8-char hex ids, easier to read in derived names. Lowercase-only because short_ids
 * are embedded in case-insensitive hostnames (preview subdomains), docker
 * container/volume names, and git branch suffixes.
 */
const SHORT_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

const SHORT_ID_LENGTH = 6;

const SHORT_ID_MAX_ATTEMPTS = 10;

const VALID_SHORT_ID_RE = /^[a-z0-9]{4,32}$/;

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
  if (context.params?.provider) {
    delete context.data.short_id;
  } else if (context.data.short_id != null) {
    if (
      typeof context.data.short_id !== 'string' ||
      !VALID_SHORT_ID_RE.test(context.data.short_id)
    ) {
      throw new BadRequest('Invalid session short_id');
    }
    return context;
  }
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

const SESSION_CREATE_EXTERNAL_FIELDS = [
  'repo_full_name',
  'base_branch',
  'initial_prompt',
  'is_global',
  'create_new_branch',
  'branch_name',
  'auto_push',
  'usage_limit_action',
  'usage_limit',
  'agent_config_id',
  'agent_sdk',
  'model',
  'model_params',
  'plugins',
  'auto_load_skills',
  'mcp_servers',
  'is_shared',
  'initial_files',
  'label',
  'max_budget_usd',
];

const SESSION_PATCH_EXTERNAL_FIELDS = [
  'label',
  'pr_description',
  'is_shared',
  'auto_push',
  'last_viewed_at',
  'is_preview_public',
  'is_preview_users_public',
  'is_preview_ip_public',
  'usage_limit_action',
  'usage_limit',
  'mcp_servers',
  'auto_load_skills',
  'agent_config_id',
  'agent_sdk',
  'model',
  'model_params',
  'review_agent_config_id',
  'review_agent_sdk',
  'review_model',
  'review_model_params',
  'max_budget_usd',
];

const sessionsHooks = {
  before: {
    all: [requireUser, sanitizeSessionFindQuery],
    find: [takeListScope, scopeByOwnerOrShared, applySessionListFilters, applyGroupSort],
    get: [scopeByOwnerOrShared],
    create: [
      only(SESSION_CREATE_EXTERNAL_FIELDS),
      scopeByUser,
      coerceIsSharedOnWrite,
      applyUserDefaultUsageLimitsOnCreate,
      normalizeUsageLimitOnWrite,
      normalizeMaxBudgetOnWrite,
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
      only(SESSION_PATCH_EXTERNAL_FIELDS),
      handleSessionLastViewedPatch,
      requireOwnSession,
      coerceIsSharedOnWrite,
      normalizeUsageLimitOnWrite,
      normalizeMaxBudgetOnWrite,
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

export function registerSessionHooks(service) {
  service.hooks(sessionsHooks);
}
