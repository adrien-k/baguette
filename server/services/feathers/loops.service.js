import { KnexService } from '@feathersjs/knex';
import { BadRequest, NotFound } from 'feathers/errors';
import { requireUser, scopeByUser, only, requireOwnRecord } from './hooks.js';
import {
  attachOwners,
  scopeByOwnerOrShared,
  stampWasShared,
  takeListScope,
} from './shared-access.js';
import { DEFAULT_PAGINATE } from '../../config.js';
import { computeNextRun, normalizeSchedule, parseDaysOfWeek } from '../loop-schedule.js';
import logger from '../../logger.js';
import { turnModelCreateFields } from '../../../shared/turn-model.js';
import { buildLoopUserMessageJson } from '../../../shared/loop-user-message.js';
import { formatLoopSessionLabel } from '../../../shared/loop-session-label.js';
import { sessionMessageIdentity } from './message-create-fields.js';
import { getAgentServiceForSession } from '../agent-session-routing.js';
import { postLastMessageLimitedLoopTurn } from '../loop-last-message-context.js';
import { getPrimaryBuilderAgent } from '../agents-db.js';
import { loadOwnedAgentConfig, resolveAgentConfigIdForRepoSdk } from '../agent-config-resolver.js';
import { isLocalRepo } from '../../../shared/repo-origin.js';
import { isApprovedUser } from '../../../shared/user-status.js';
import { resolveSessionPrStatus } from '../session-pr-status.js';
import { parseMcpServersMap } from '../mcp-server-config.js';
import { sessionMcpServersColumn } from '../mcp-server-snapshot.js';
import {
  applyUserDefaultAutoLoadSkillsOnCreate,
  parseAutoLoadSkillLabels,
  serializeAutoLoadSkillLabels,
} from '../skill-resolution.js';
import {
  usageLimitFieldsError,
  applyUserDefaultUsageLimitsOnCreate,
} from '../../lib/usage-limit.js';
import {
  coerceLoopBudgetPeriod,
  coerceOptionalPositiveUsd,
  evaluateSpendBudgets,
  formatBudgetExceededMessage,
} from '../spend-budget.js';

/** Pause a loop when its own cap or the owner's daily/monthly cap is already spent. */
async function pauseLoopIfBudgetExceeded(app, loop, params) {
  const budget = await evaluateSpendBudgets(app.get('db'), {
    userId: loop.user_id,
    sessionId: loop.session_id ?? null,
    loopId: loop.id,
  });
  const blocking = budget.exceeded_scopes.filter(
    (scope) =>
      scope.scope === 'loop' || scope.scope === 'user_daily' || scope.scope === 'user_monthly'
  );
  if (blocking.length === 0) return null;
  const message = formatBudgetExceededMessage({ ...budget, exceeded_scopes: blocking });
  await app.service('loops').patch(loop.id, { enabled: false, last_error: message }, params);
  logger.warn({ loopId: loop.id, userId: loop.user_id }, message);
  return { loop_id: loop.id, error: message };
}

function applyLoopBudgetFields(data) {
  if ('max_budget_usd' in data) {
    const parsed = coerceOptionalPositiveUsd(data.max_budget_usd, 'max_budget_usd');
    if (parsed.error) throw new BadRequest(parsed.error);
    if (!parsed.skip) data.max_budget_usd = parsed.value;
  }
  if ('budget_period' in data) {
    const parsed = coerceLoopBudgetPeriod(data.budget_period);
    if (parsed.error) throw new BadRequest(parsed.error);
    if (!parsed.skip) data.budget_period = parsed.value;
  }
}

/** Fields a client may set. Everything else (bookkeeping, user_id) is server-owned. */
const WRITABLE_FIELDS = [
  'repo_full_name',
  'name',
  'base_branch',
  'prompt',
  'initial_message',
  'create_new_branch',
  'auto_push',
  'usage_limit_action',
  'usage_limit',
  'single_session',
  'clear_context',
  'limit_context_to_last_message',
  'is_global',
  'agent_sdk',
  'agent_config_id',
  'model',
  'model_params',
  'plugins',
  'mcp_servers',
  'auto_load_skills',
  'schedule_type',
  'interval_minutes',
  'time_of_day',
  'days_of_week',
  'timezone',
  'enabled',
  'session_id',
  'is_shared',
  'max_budget_usd',
  'budget_period',
];

const SCHEDULE_FIELDS = [
  'schedule_type',
  'interval_minutes',
  'time_of_day',
  'days_of_week',
  'timezone',
];

/**
 * Loops service (table: loops). A loop is a saved session template plus a recurrence; the
 * scheduler asks this service to run the ones that are due, which creates a real session.
 */
class LoopsService extends KnexService {
  setup(app) {
    this.app = app;
  }

  /**
   * Run every enabled loop whose next_run_at has passed. Sequential: each run spawns an agent
   * session, so firing a backlog in parallel would compete for CPU and API rate limits.
   */
  async runDue(nowMs = Date.now()) {
    const db = this.app.get('db');
    const due = await applyActiveSessionLoopScope(
      db('loops')
        .where('loops.enabled', true)
        .whereNotNull('loops.next_run_at')
        .where('loops.next_run_at', '<=', new Date(nowMs).toISOString())
    ).orderBy('loops.next_run_at', 'asc');

    const results = [];
    for (const loop of due) {
      results.push(await this.runLoop(loop, nowMs));
    }
    return results;
  }

  /**
   * Fire one loop: re-arm it, then create the session. Re-arming first means a loop whose
   * session creation fails waits for its next slot instead of retrying on every tick.
   */
  /** Trigger one run on demand (owner only). The loop must be enabled. */
  async runNow(id, params) {
    const loop = await this.get(id, params);
    if (!loop.enabled) throw new BadRequest('Enable the loop before running it');
    return this.runLoop(loop);
  }

  async runLoop(loop, nowMs = Date.now()) {
    const service = this.app.service('loops');
    const params = { user: { id: loop.user_id } };
    let nextRunAt = null;
    try {
      nextRunAt = computeNextRun(loopSchedule(loop), nowMs);
    } catch (err) {
      // A row whose recurrence no longer validates would otherwise be picked up forever.
      logger.error({ err, loopId: loop.id }, 'Loop has an invalid schedule — disabling it');
      await service.patch(loop.id, { enabled: false, last_error: err.message }, params);
      return { loop_id: loop.id, error: err.message };
    }
    await service.patch(
      loop.id,
      { last_run_at: new Date(nowMs).toISOString(), next_run_at: nextRunAt },
      params
    );

    try {
      const user = await this.app.service('users').get(loop.user_id, {});
      if (!isApprovedUser(user)) {
        const skipped = 'Loop owner is not approved — skipped this occurrence';
        logger.warn({ loopId: loop.id, userId: loop.user_id }, skipped);
        await service.patch(loop.id, { last_error: skipped }, params);
        return { loop_id: loop.id, skipped };
      }
      const budgetBlock = await pauseLoopIfBudgetExceeded(this.app, loop, params);
      if (budgetBlock) return budgetBlock;
      const outcome = loop.single_session
        ? await this._runInTiedSession(loop, user)
        : { session_id: (await this._startSession(loop, user)).id };

      if (outcome.skipped) {
        logger.info({ loopId: loop.id }, `Loop run skipped: ${outcome.skipped}`);
        await service.patch(loop.id, { last_error: outcome.skipped }, params);
        return { loop_id: loop.id, skipped: outcome.skipped };
      }

      const patch = { last_session_id: outcome.session_id, last_error: null };
      if (loop.single_session) patch.session_id = outcome.session_id;
      await service.patch(loop.id, patch, params);
      logger.info({ loopId: loop.id, sessionId: outcome.session_id }, 'Loop ran');
      return { loop_id: loop.id, session_id: outcome.session_id };
    } catch (err) {
      logger.error({ err, loopId: loop.id }, 'Loop run failed');
      await service.patch(loop.id, { last_error: err.message ?? String(err) }, params);
      return { loop_id: loop.id, error: err.message ?? String(err) };
    }
  }

  async _startSession(loop, user) {
    const db = this.app.get('db');
    let runNumber = 1;
    if (!loop.single_session) {
      const row = await db('sessions').where({ loop_id: loop.id }).count('* as count').first();
      runNumber = Number(row?.count ?? 0) + 1;
    }
    const label = formatLoopSessionLabel(loop, runNumber);
    return this.app.service('sessions').create(sessionDataFromLoop(loop, { label }), { user });
  }

  /**
   * Run a single-session loop: the whole loop lives in one session and worktree, so instead of
   * starting something new we compact what the agent has accumulated and re-send the prompt.
   * When `clear_context` is set, the run clears SDK context instead of compacting. When
   * `limit_context_to_last_message` is also set, the previous assistant message is carried
   * into the next turn.
   *
   * Returns `{ session_id }`, or `{ skipped }` when the session is mid-turn — piling a new run
   * onto a turn that has not finished would interleave two conversations.
   */
  async _runInTiedSession(loop, user) {
    const db = this.app.get('db');
    const tied = loop.session_id
      ? await db('sessions').where({ id: loop.session_id }).first()
      : null;

    // First run, or the session was archived/removed since: start one and tie the loop to it.
    if (!tied || tied.archived_at) {
      return { session_id: (await this._startSession(loop, user)).id };
    }
    if (tied.status === 'provisioning' || tied.status === 'archiving') {
      return {
        skipped: 'Session is provisioning or archiving — skipped this occurrence',
      };
    }
    const builder = await getPrimaryBuilderAgent(db, tied.id);
    if (builder && BUSY_AGENT_STATUSES.has(builder.status)) {
      return { skipped: 'Previous run was still in progress — skipped this occurrence' };
    }
    const prStatus = await resolveSessionPrStatus(this.app, tied, user, {
      treatStoredClosedAsTerminal: true,
      logLabel: 'PR status refresh for loop run',
    });
    if (prStatus === 'closed' || prStatus === 'merged') {
      logger.info(
        { loopId: loop.id, sessionId: tied.id, prStatus },
        'Tied session PR is closed or merged — starting a new session'
      );
      return { session_id: (await this._startSession(loop, user)).id };
    }

    const userParams = { user: { id: loop.user_id } };
    const promptMessage = buildLoopUserMessageJson(loop.prompt, {
      title: loop.name?.trim() || 'Loop run',
    });
    const turnModel = turnModelCreateFields(loop);
    if (!builder) {
      return { session_id: (await this._startSession(loop, user)).id };
    }
    // A loop whose model was switched to another agent SDK (e.g. its agent_config_id points
    // at a pi config) while tied to a session whose builder runs a different SDK would post
    // user rows no runtime accepts: the dispatch drops them and the builder is stranded in
    // `running`, so every later occurrence is skipped. Refuse the run with a clear reason.
    const loopSdk = loop.agent_sdk?.trim();
    if (loopSdk && builder.agent_sdk && loopSdk !== builder.agent_sdk) {
      return {
        skipped:
          `Loop model uses agent SDK "${loopSdk}" but the tied session's builder runs ` +
          `"${builder.agent_sdk}" — update the loop model or clear the session tie`,
      };
    }
    const identity = sessionMessageIdentity(builder, { ...loop, ...turnModel });

    const agent = await getAgentServiceForSession(this.app, tied);
    if (loop.clear_context) {
      await postLastMessageLimitedLoopTurn(this.app, {
        agentService: agent,
        builder,
        sessionId: tied.id,
        prompt: loop.prompt,
        title: loop.name?.trim() || 'Loop run',
        identity,
        userParams,
        userId: loop.user_id,
        includeLastMessage: !!loop.limit_context_to_last_message,
      });
      return { session_id: tied.id };
    }
    await agent.prepareTiedSessionLoopCompaction({
      sessionId: tied.id,
      promptMessageJson: promptMessage,
      identity,
      userParams,
    });
    return { session_id: tied.id };
  }
}

/** Builder agent statuses that mean a tied loop run should be skipped. */
const BUSY_AGENT_STATUSES = new Set(['running', 'approval']);

/**
 * Standalone loops, plus loops created from a session that is still active.
 * Session-created loops whose session is archived (or gone) stay in the table
 * but are hidden from find/get and skipped by `runDue`.
 */
function applyActiveSessionLoopScope(query) {
  return query.where(function () {
    this.where('loops.created_from_session', 0).orWhereExists(function () {
      this.select('*')
        .from('sessions')
        .whereRaw('sessions.id = loops.session_id')
        .whereNull('sessions.archived_at');
    });
  });
}

const BOOLEAN_QUERY_FIELDS = [
  'enabled',
  'create_new_branch',
  'auto_push',
  'single_session',
  'clear_context',
  'limit_context_to_last_message',
  'is_global',
  'created_from_session',
  'is_shared',
];

/** REST query strings (`"true"`) do not match SQLite integer booleans. */
function sqliteBool(value) {
  if (value === true || value === 1 || value === '1' || value === 'true') return 1;
  if (value === false || value === 0 || value === '0' || value === 'false') return 0;
  return value;
}

function coerceBooleanQuery(context) {
  const query = context.params.query;
  if (!query) return context;
  for (const field of BOOLEAN_QUERY_FIELDS) {
    if (field in query) query[field] = sqliteBool(query[field]);
  }
  return context;
}

function scopeActiveSessionLoops(context) {
  const query = context.params.knex ?? context.service.createQuery(context.params);
  context.params.knex = applyActiveSessionLoopScope(query);
  return context;
}

function loopSchedule(loop) {
  return {
    type: loop.schedule_type,
    interval_minutes: loop.interval_minutes,
    time_of_day: loop.time_of_day,
    days_of_week: parseDaysOfWeek(loop.days_of_week),
    timezone: loop.timezone,
  };
}

/** The `sessions.create` payload for one run of `loop`. */
function sessionDataFromLoop(loop, { label } = {}) {
  const initialMessage =
    loop.single_session && loop.initial_message?.trim() ? loop.initial_message.trim() : null;
  const initialPrompt = initialMessage ? `${initialMessage}\n\n${loop.prompt}` : loop.prompt;
  const data = {
    loop_id: loop.id,
    initial_prompt: initialPrompt,
    create_new_branch: !!loop.create_new_branch,
    auto_push: !!loop.auto_push,
    usage_limit_action: loop.usage_limit_action ?? 'stop',
    usage_limit: loop.usage_limit ?? null,
  };
  if (label) data.label = label;
  if (loop.is_global) {
    data.is_global = true;
  } else {
    data.repo_full_name = loop.repo_full_name;
    data.base_branch = loop.base_branch;
  }
  if (loop.agent_config_id) data.agent_config_id = loop.agent_config_id;
  if (loop.agent_sdk) data.agent_sdk = loop.agent_sdk;
  if (loop.model) data.model = loop.model;
  if (loop.model_params) data.model_params = loop.model_params;
  const plugins = parseJsonArray(loop.plugins);
  if (plugins?.length) data.plugins = plugins;
  const autoLoadSkills = parseAutoLoadSkillLabels(loop.auto_load_skills);
  if (autoLoadSkills.length) data.auto_load_skills = autoLoadSkills;
  if (loop.mcp_servers != null && loop.mcp_servers !== '') {
    data.mcp_servers = parseMcpServersMap(loop.mcp_servers);
    data.mcp_servers_locked = true;
  }
  data.is_shared = !!loop.is_shared;
  return data;
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function applySchedule(data, schedule) {
  data.schedule_type = schedule.type;
  data.interval_minutes = schedule.interval_minutes;
  data.time_of_day = schedule.time_of_day;
  data.days_of_week = schedule.days_of_week ? JSON.stringify(schedule.days_of_week) : null;
  data.timezone = schedule.timezone;
}

function normalizeSchedulePayload(input) {
  try {
    return normalizeSchedule(input);
  } catch (err) {
    throw new BadRequest(err.message);
  }
}

async function resolveTiedSession(context) {
  const sessionId = context.data.session_id;
  if (sessionId == null) return context;
  const userId = context.params.user?.id;
  const session = await context.app.get('db')('sessions').where({ id: sessionId }).first();
  if (!session || (userId && session.user_id !== userId) || session.archived_at) {
    throw new NotFound('Session not found');
  }
  context.data.session_id = session.id;
  return context;
}

function serializePlugins(context) {
  const { plugins } = context.data;
  if (Array.isArray(plugins)) context.data.plugins = JSON.stringify(plugins);
  else if (plugins === null) context.data.plugins = null;
  else if (plugins === undefined) delete context.data.plugins;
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
  if (!Array.isArray(labels))
    throw new BadRequest('auto_load_skills must be an array of skill labels');
  context.data.auto_load_skills = serializeAutoLoadSkillLabels(labels);
  return context;
}

async function snapshotMcpServers(context) {
  const userId = context.params.user?.id ?? context.data.user_id;
  const db = context.app.get('db');
  if (context.method === 'patch') {
    if (!('mcp_servers' in context.data)) return context;
    const existing = await db('loops').where({ id: context.id }).first();
    context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
      override: context.data.mcp_servers,
      existing: existing?.mcp_servers,
    });
    return context;
  }
  context.data.mcp_servers = await sessionMcpServersColumn(db, userId, {
    override: context.data.mcp_servers,
    locked: false,
  });
  return context;
}

async function resolveRepo(context) {
  if (context.data.is_global) {
    context.data.repo_id = null;
    context.data.repo_full_name = '';
    context.data.base_branch = '';
    return context;
  }
  const fullName = context.data.repo_full_name;
  if (!fullName) throw new BadRequest('repo_full_name is required');
  const repo = await context.app.get('db')('repos').where({ full_name: fullName }).first();
  if (!repo) throw new NotFound(`Unknown repository "${fullName}"`);
  context.data.repo_id = repo.id;
  context.params.resolvedRepo = repo;
  return context;
}

async function normalizeAgentConfigOnLoopWrite(context) {
  const userId = context.params.user?.id;
  if (!userId) return context;
  const db = context.app.get('db');
  const data = context.data;
  if (data.agent_config_id == null && data.agent_sdk == null) {
    if (context.method === 'patch') return context;
  }
  let configId = data.agent_config_id != null ? Number(data.agent_config_id) : null;
  if (!configId && data.agent_sdk) {
    const repoId = data.repo_id ?? null;
    configId = await resolveAgentConfigIdForRepoSdk(db, userId, repoId, data.agent_sdk);
  }
  if (!configId && process.env.VITEST) {
    const sdkHint = data.agent_sdk != null ? String(data.agent_sdk).trim() : 'claude';
    const { ensureTestClaudeConfig, ensureTestPiConfig, insertTestAgentConfig } =
      await import('../../test-utils/agent-configs.js');
    if (sdkHint === 'mock') {
      const { registerAllSdkPlugins } = await import('../../agent-sdks/index.js');
      const { ensureSdkDefaultConfig } = await import('../../agent-sdks/registry.js');
      registerAllSdkPlugins();
      configId = await ensureSdkDefaultConfig('mock', db, userId);
    } else if (sdkHint === 'pi') {
      configId = await ensureTestPiConfig(db, userId);
    } else if (sdkHint === 'cursor') {
      configId = await insertTestAgentConfig(db, userId, {
        sdk: 'cursor',
        apiKey: 'cursor-test-key',
        apiKeyEnvVar: null,
      });
    } else if (sdkHint === 'antigravity' || sdkHint === 'codex') {
      configId = await insertTestAgentConfig(db, userId, {
        sdk: sdkHint,
        apiKey: null,
        apiKeyEnvVar: null,
      });
    } else {
      configId = await ensureTestClaudeConfig(db, userId);
    }
  }
  if (!configId) throw new BadRequest('agent_config_id is required');
  const config = await loadOwnedAgentConfig(db, configId, userId);
  data.agent_config_id = configId;
  data.agent_sdk = config.sdk;
  return context;
}

/** `usage_limit_action` / `usage_limit` are optional but must be valid when sent. */
function assertUsageLimitFields(data) {
  const error = usageLimitFieldsError(data);
  if (error) throw new BadRequest(error);
}

function normalizeCreate(context) {
  const data = context.data;
  data.is_global = !!data.is_global;
  if (data.is_global) {
    data.repo_full_name = '';
    data.base_branch = '';
    data.create_new_branch = false;
    data.auto_push = false;
  } else if (!data.base_branch) {
    throw new BadRequest('base_branch is required');
  }
  if (!data.prompt?.trim()) throw new BadRequest('prompt is required');
  data.initial_message = data.initial_message?.trim() ? String(data.initial_message) : null;
  assertUsageLimitFields(data);
  applyLoopBudgetFields(data);

  applySchedule(data, normalizeSchedulePayload(data));
  data.enabled = data.enabled === undefined ? true : !!data.enabled;
  data.create_new_branch = data.create_new_branch === undefined ? true : !!data.create_new_branch;
  data.auto_push = data.auto_push === undefined ? true : !!data.auto_push;
  data.is_shared = !!data.is_shared;
  const repo = context.params.resolvedRepo;
  if (!data.is_global && isLocalRepo(repo ?? data.repo_full_name)) {
    data.auto_push = false;
  }
  data.single_session = !!data.single_session;
  if (data.single_session) {
    const includeLast = !!data.limit_context_to_last_message;
    data.clear_context = !!data.clear_context || includeLast;
    data.limit_context_to_last_message = data.clear_context && includeLast;
  } else {
    data.clear_context = false;
    data.limit_context_to_last_message = false;
  }
  if (data.session_id != null) {
    data.session_id = Number(data.session_id);
    data.single_session = true;
    data.created_from_session = true;
  } else {
    data.session_id = null;
    data.created_from_session = false;
  }
  data.next_run_at = data.enabled ? computeNextRun(loopSchedule(data)) : null;
  return context;
}

/**
 * `runNow(id)` puts the id on `context.data` (a number or string), not `context.id`.
 * Patch/remove already set `context.id`. Also accept `{ id }` for object payloads.
 */
function loopRecordId(context) {
  if (context.id != null) return context.id;
  const data = context.data;
  if (typeof data === 'number' || typeof data === 'string') {
    context.id = data;
    return data;
  }
  if (data != null && typeof data === 'object' && data.id != null) {
    context.id = data.id;
    return data.id;
  }
  return null;
}

const requireOwnedLoopRecord = requireOwnRecord({
  table: 'loops',
  notFoundMessage: 'Loop not found',
  stashParam: 'existingLoop',
  allowInternal: false,
  idFrom: loopRecordId,
});

async function stashLoopSideEffects(context) {
  const loop = context.params.existingLoop;
  context.params.was_shared = !!loop.is_shared;
  if (loop.repo_id) {
    context.params.loopRepo = await context.app
      .get('db')('repos')
      .where({ id: loop.repo_id })
      .first();
  }
  return context;
}

/**
 * Verify ownership before patching, removing, or runNow, and drop the SELECT builder
 * `scopeByUser` left on params — `_patch` would consume it for its UPDATE and then
 * find no rows to return. Internal calls with no user still load the row by id so
 * schedule bookkeeping can stash `existingLoop`.
 */
async function requireOwnLoop(context) {
  const loopId = loopRecordId(context);
  if (loopId == null) throw new BadRequest('Loop id is required');
  const userId = context.params.user?.id;
  if (userId == null) {
    const loop = await context.app.get('db')('loops').where({ id: loopId }).first();
    if (!loop) throw new NotFound('Loop not found');
    context.params.existingLoop = loop;
    delete context.params.knex;
    return stashLoopSideEffects(context);
  }
  await requireOwnedLoopRecord(context);
  return stashLoopSideEffects(context);
}

/**
 * Clear `sessions.loop_id` before the loop row is removed. SQLite could do the same with
 * `REFERENCES loops(id) ON DELETE SET NULL`, but migration 020 left the column without an FK
 * so `loops` / `sessions` migrations are not coupled (see that migration and AGENTS.md).
 */
async function clearSessionLoopReferences(context) {
  const loopId = context.id;
  if (loopId == null) return context;
  await context.app.get('db')('sessions').where({ loop_id: loopId }).update({ loop_id: null });
  return context;
}

function normalizePatch(context) {
  const data = context.data;
  const existing = context.params.existingLoop;
  if (context.params.provider && 'session_id' in data) delete data.session_id;

  if ('prompt' in data && !data.prompt?.trim()) throw new BadRequest('prompt is required');
  if ('initial_message' in data) {
    data.initial_message = data.initial_message?.trim() ? String(data.initial_message) : null;
  }
  assertUsageLimitFields(data);
  applyLoopBudgetFields(data);
  for (const field of [
    'enabled',
    'create_new_branch',
    'auto_push',
    'single_session',
    'clear_context',
    'limit_context_to_last_message',
    'is_shared',
  ]) {
    if (field in data) data[field] = !!data[field];
  }
  const loopRepo = context.params.loopRepo;
  if (
    'auto_push' in data &&
    !existing.is_global &&
    isLocalRepo(loopRepo ?? existing.repo_full_name)
  ) {
    data.auto_push = false;
  }
  // Turning single-session off frees the loop from the session it was pinned to; turning it on
  // starts a new one on the next run rather than adopting whatever ran last.
  if ('single_session' in data && data.single_session !== !!existing.single_session) {
    data.session_id = null;
    if (!data.single_session) data.created_from_session = false;
  }
  const singleSession = 'single_session' in data ? data.single_session : !!existing.single_session;
  if (!singleSession) {
    data.clear_context = false;
    data.limit_context_to_last_message = false;
  } else {
    let clearContext = 'clear_context' in data ? data.clear_context : !!existing.clear_context;
    if ('limit_context_to_last_message' in data && data.limit_context_to_last_message) {
      clearContext = true;
    }
    if ('clear_context' in data || 'limit_context_to_last_message' in data) {
      data.clear_context = clearContext;
    }
    if (!clearContext) {
      data.limit_context_to_last_message = false;
    } else if ('limit_context_to_last_message' in data) {
      data.limit_context_to_last_message = !!data.limit_context_to_last_message;
    }
  }

  const scheduleTouched = SCHEDULE_FIELDS.some((f) => f in data);
  if (scheduleTouched) {
    applySchedule(
      data,
      normalizeSchedulePayload({ ...loopSchedule(existing), ...scheduleAlias(data) })
    );
  }

  // Re-arm whenever the recurrence or the on/off switch moves; a disabled loop has no next run.
  const enabled = 'enabled' in data ? data.enabled : !!existing.enabled;
  if (scheduleTouched || 'enabled' in data) {
    data.next_run_at = enabled ? computeNextRun(loopSchedule({ ...existing, ...data })) : null;
  }
  data.updated_at = new Date().toISOString();
  return context;
}

/** Map the flat `schedule_*` patch fields onto the shape `normalizeSchedule` reads. */
function scheduleAlias(data) {
  const out = {};
  if ('schedule_type' in data) out.type = data.schedule_type;
  for (const field of ['interval_minutes', 'time_of_day', 'days_of_week', 'timezone']) {
    if (field in data) out[field] = data[field];
  }
  return out;
}

/** JSON columns back to arrays, SQLite integers back to booleans. */
function formatLoop(loop) {
  if (!loop) return loop;
  return {
    ...loop,
    days_of_week: parseDaysOfWeek(loop.days_of_week),
    plugins: parseJsonArray(loop.plugins) ?? [],
    auto_load_skills: parseAutoLoadSkillLabels(loop.auto_load_skills),
    mcp_servers:
      loop.mcp_servers == null || loop.mcp_servers === ''
        ? null
        : parseMcpServersMap(loop.mcp_servers),
    enabled: !!loop.enabled,
    create_new_branch: !!loop.create_new_branch,
    auto_push: !!loop.auto_push,
    single_session: !!loop.single_session,
    clear_context: !!loop.clear_context,
    limit_context_to_last_message: !!loop.limit_context_to_last_message,
    is_global: !!loop.is_global,
    is_shared: !!loop.is_shared,
    created_from_session: !!loop.created_from_session,
    session_id: loop.session_id ?? null,
    last_session_id: loop.last_session_id ?? null,
    initial_message: loop.initial_message ?? null,
  };
}

function formatResult(context) {
  const result = context.result;
  if (!result) return context;
  if (Array.isArray(result?.data))
    context.result = { ...result, data: result.data.map(formatLoop) };
  else if (Array.isArray(result)) context.result = result.map(formatLoop);
  else context.result = formatLoop(result);
  return context;
}

function loopsFromResult(result) {
  if (!result) return [];
  if (Array.isArray(result?.data)) return result.data;
  if (Array.isArray(result)) return result;
  return [result];
}

function writeLoopsToResult(context, loops) {
  const result = context.result;
  if (Array.isArray(result?.data)) context.result = { ...result, data: loops };
  else if (Array.isArray(result)) context.result = loops;
  else context.result = loops[0];
}

function attachedSessionId(loop) {
  return loop.session_id || loop.last_session_id || null;
}

async function syncTiedSessionShare(context) {
  const existing = context.params.existingLoop;
  const loop = context.result;
  if (!existing?.single_session || !existing.session_id || !loop) return context;
  if (!!existing.is_shared === !!loop.is_shared) return context;
  const user = context.params.user;
  if (!user?.id) return context;
  await context.app
    .service('sessions')
    .patch(existing.session_id, { is_shared: !!loop.is_shared }, { user });
  return context;
}

async function attachTiedSessions(context) {
  const loops = loopsFromResult(context.result);
  const ids = [...new Set(loops.map(attachedSessionId).filter(Boolean))];
  if (!ids.length) return context;
  const rows = await context.app
    .get('db')('sessions')
    .whereIn('id', ids)
    .select('id', 'label', 'repo_id', 'repo_full_name', 'is_global');
  const byId = new Map(
    rows.map((s) => [s.id, { ...s, is_global: !!s.is_global, repo_id: s.repo_id ?? null }])
  );
  writeLoopsToResult(
    context,
    loops.map((loop) => {
      const id = attachedSessionId(loop);
      const tied_session = id ? (byId.get(id) ?? null) : null;
      if (!tied_session) return loop;
      return {
        ...loop,
        tied_session,
        session_link: loop.created_from_session ? 'strong' : 'weak',
      };
    })
  );
  return context;
}

async function orderByNewestFirst(context) {
  // Build on the query `scopeByUser` left behind — a fresh one would drop the user scoping.
  const query = context.params.knex ?? context.service.createQuery(context.params);
  context.params.knex = query.orderBy('created_at', 'desc');
  return context;
}

const loopsHooks = {
  before: {
    all: [requireUser],
    find: [
      takeListScope,
      coerceBooleanQuery,
      scopeByOwnerOrShared,
      scopeActiveSessionLoops,
      orderByNewestFirst,
    ],
    get: [scopeByOwnerOrShared, scopeActiveSessionLoops],
    create: [
      only(WRITABLE_FIELDS),
      scopeByUser,
      resolveTiedSession,
      resolveRepo,
      serializePlugins,
      applyUserDefaultAutoLoadSkillsOnCreate,
      serializeAutoLoadSkills,
      snapshotMcpServers,
      normalizeAgentConfigOnLoopWrite,
      applyUserDefaultUsageLimitsOnCreate,
      normalizeCreate,
    ],
    patch: [
      requireOwnLoop,
      only(WRITABLE_FIELDS),
      serializePlugins,
      serializeAutoLoadSkills,
      snapshotMcpServers,
      normalizeAgentConfigOnLoopWrite,
      normalizePatch,
    ],
    remove: [requireOwnLoop, clearSessionLoopReferences],
    runNow: [requireOwnLoop],
  },
  after: {
    find: [formatResult, attachTiedSessions, attachOwners],
    get: [formatResult, attachTiedSessions, attachOwners],
    create: [formatResult, attachTiedSessions, attachOwners],
    patch: [formatResult, attachTiedSessions, attachOwners, syncTiedSessionShare, stampWasShared],
    remove: [formatResult],
  },
};

export function registerLoopsService(app, path = 'loops') {
  const options = {
    Model: app.get('db'),
    name: 'loops',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  app.use(path, new LoopsService(options), {
    methods: ['find', 'get', 'create', 'patch', 'remove', 'runNow'],
  });
  app.service(path).hooks(loopsHooks);
}
