import { ARCHIVED_STATUS, ARCHIVING_STATUS } from './session-status.js';
import { sessionGitAuth, sessionRepoIsLocal } from './session-repo.js';

import logger from '../../logger.js';

import { isGlobalSession } from '../../../shared/session-scope.js';

import { computeSessionGitStatus, sessionNeedsPrMetadataSync } from '../session-git-status.js';
import { isBuilderAgentAwaitingUser } from '../agent-awaiting-user.js';
import { getPrimaryBuilderAgent, getReviewerAgent } from '../agents-db.js';
import { patchAgentInternal } from '../feathers/agents.service.js';

import { getSdkPlugin, listSdkPlugins } from '../../agent-sdks/registry.js';

import { getAgentById } from '../agents-db.js';
import {
  USAGE_LIMIT_RESUME_PROMPT,
  computeResumeAtMs,
  MAX_UNKNOWN_RESET_RETRIES,
  usageLimitStatusText,
  allowsOverage,
  blockingLimitWindow,
  nearlyFull,
} from '../../lib/usage-limit.js';
import { getCachedSubscriptionLimits } from '../../lib/subscription-limits.js';

import { loopUserRowSubtypeFromMessageJson } from '../../../shared/loop-user-message.js';
import {
  buildUserTurnMessageJson,
  sessionMessageIdentity,
} from '../feathers/message-create-fields.js';
import {
  isApprovalResponseMessage,
  isApprovalResponseMessageJson,
} from '../../../shared/turn-model.js';
import { extractUserTextFromUserPayload } from '../../../shared/user-message-content.js';
import { emitBudgetAlertsAfterUsage } from '../turn-usage.js';

export async function onMessageCreated(service, message) {
  const sessionId = message.session_id;
  if (!sessionId) return;
  if (message.type !== 'user') return;
  const db = service.app.get('db');
  const messageAgent =
    message.agent_id != null
      ? await db('agents').where({ id: message.agent_id, session_id: sessionId }).first()
      : null;
  if (messageAgent?.agent_type === 'reviewer') {
    await service.onReviewerMessageCreated(message);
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
    await patchAgentInternal(service.app, builder.id, { status: 'running' }, session.user_id);
  }
}

export async function onReviewerMessageCreated(service, message) {
  const sessionId = message.session_id;
  const db = service.app.get('db');
  const session = await db('sessions').where({ id: sessionId }).first();
  if (!session || session.archived_at) return;

  const reviewer =
    message.agent_id != null
      ? await db('agents').where({ id: message.agent_id }).first()
      : await getReviewerAgent(db, sessionId);
  if (reviewer && reviewer.status !== 'running') {
    await patchAgentInternal(service.app, reviewer.id, { status: 'running' }, session.user_id);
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
export async function insertUsageRow(
  service,
  session,
  rowFields,
  { patchSessionCost = false, costUsd } = {}
) {
  if (!session) return 0;
  const db = service.app.get('db');
  const cost = Number(costUsd ?? rowFields.cost_usd ?? 0) || 0;
  await db('usage').insert({
    session_id: session.id,
    user_id: session.user_id,
    repo_full_name: session.repo_full_name,
    ...rowFields,
  });
  if (patchSessionCost && cost > 0) {
    const latest = await db('sessions').where({ id: session.id }).first();
    await service.app
      .service('sessions')
      .patch(
        session.id,
        { total_cost_usd: parseFloat(latest?.total_cost_usd ?? 0) + cost },
        { provider: undefined, user: { id: session.user_id } }
      );
  }
  try {
    await emitBudgetAlertsAfterUsage(service.app, { session, costUsd: cost });
  } catch (err) {
    logger.warn({ sessionId: session.id, err: err?.message }, 'Failed to emit spend budget alert');
  }
  return cost;
}

/**
 * Drop SDK running-total maps for a chat session or review turn. Plugins that
 * do not track totals no-op (`resetUsageTotals` is optional).
 */
export function resetUsageTotals(service, totalsKey) {
  for (const plugin of listSdkPlugins()) {
    plugin.resetUsageTotals?.(totalsKey);
  }
}

export async function onTurnStart(service, sessionId) {
  const db = service.app.get('db');
  const session = await db('sessions').where({ id: sessionId }).first();
  if (session) {
    service.emit('turn:start', { session_id: sessionId, user_id: session.user_id });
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
export async function onUsageLimit(service, sessionId, agentId, limit) {
  try {
    const db = service.app.get('db');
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
      const attempt = resetAtMs == null ? (service.usageLimitRetries.get(sessionId) ?? 0) : 0;
      if (attempt >= MAX_UNKNOWN_RESET_RETRIES) {
        service.usageLimitRetries.delete(sessionId);
        action = 'stop';
        gaveUp = true;
      } else {
        if (resetAtMs == null) service.usageLimitRetries.set(sessionId, attempt + 1);
        else service.usageLimitRetries.delete(sessionId);
        resumeAtMs = computeResumeAtMs(resetAtMs, Date.now(), Math.random, attempt);
        try {
          await service.scheduleUsageLimitResume(session, agent, limit.sdk, resumeAtMs);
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
    await service.app.service('messages').create(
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
    if (resumeAtMs) await service.onActivity(session);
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
export async function checkUsageLimitGate(
  service,
  sessionId,
  agentId,
  { agentConfigId = null, fresh = false } = {}
) {
  try {
    const db = service.app.get('db');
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
        app: service.app,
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
      await service.noteOverageCrossing(session, agent, plugin.label ?? sdk, Boolean(blocking));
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
export async function noteOverageCrossing(service, session, agent, label, overLimit) {
  try {
    const state = service.overageCrossings.get(session.id) ?? { sawBelow: false, notified: false };
    service.overageCrossings.set(session.id, state);
    if (!overLimit) {
      state.sawBelow = true;
      state.notified = false;
      return;
    }
    if (!state.sawBelow || state.notified) return;
    state.notified = true;
    await service.app.service('messages').create(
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
export async function cancelUsageLimitResume(service, sessionId) {
  service.usageLimitRetries.delete(sessionId);
  return service.app
    .get('db')('queued_messages')
    .where({
      session_id: sessionId,
      kind: 'scheduled',
      message_json: buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT),
    })
    .delete();
}

/** One pending "continue" message per agent: a newer limit hit replaces the earlier one. */
export async function scheduleUsageLimitResume(service, session, agent, sdk, resumeAtMs) {
  const message_json = buildUserTurnMessageJson(USAGE_LIMIT_RESUME_PROMPT);
  await service.app
    .get('db')('queued_messages')
    .where({ session_id: session.id, agent_id: agent.id, kind: 'scheduled', message_json })
    .delete();
  await service.app.service('queued-messages').schedule(
    {
      session_id: session.id,
      message_json,
      send_at: new Date(resumeAtMs).toISOString(),
      ...sessionMessageIdentity(agent, { agent_sdk: sdk }),
    },
    { user: { id: session.user_id } }
  );
}

export async function onTurnComplete(service, sessionId, agentId = null) {
  // A turn that finished normally ends any run of limit hits with an unknown reset time.
  service.usageLimitRetries.delete(sessionId);
  const db = service.app.get('db');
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
      await service.flushQueuedApprovalResponses(sessionId, agent.id);
    }
    service.emit('turn:complete', { session_id: sessionId, user_id: session.user_id });
    return;
  }

  const fresh = await db('sessions').where({ id: sessionId }).first();
  if (fresh) {
    try {
      await service.maybeAutoPushAfterTurn(fresh, agent);
    } catch (err) {
      logger.warn(
        { sessionId, err: err?.message },
        'sessions: auto-push after turn failed unexpectedly'
      );
      const errorMsg = err?.message || 'Push failed';
      const mergedPr = err?.data?.merged_pr === true;
      try {
        await service._postStatusMessage(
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
    await service.flushNextQueuedTurn(sessionId, agent.id);
  }

  const after = await db('sessions').where({ id: sessionId }).first();
  if (after) {
    service.emit('turn:complete', { session_id: sessionId, user_id: after.user_id });
  }
}

/** Push and sync the PR after a builder turn when auto-push is enabled (usage already recorded). */
export async function maybeAutoPushAfterTurn(service, session, agent) {
  if (!session?.auto_push || isGlobalSession(session) || !session.session_path) return;
  if (agent && agent.agent_type !== 'builder') return;
  if (await sessionRepoIsLocal(service.app, session)) return;
  const user = await service.app.service('users').get(session.user_id, {});
  const auth = await sessionGitAuth(service.app, session, user);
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

  await service.push(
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
export async function flushQueuedApprovalResponses(service, sessionId, agentId) {
  if (agentId == null) return;
  const db = service.app.get('db');
  const ready = await service.prepareQueuedTurnFlush(sessionId, agentId);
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
    const row = await service.releaseQueuedTurn(queued, ready.agentRow, {
      skipAgentDispatch: true,
      skipTurnQueue: true,
      batchTurnId,
    });
    created.push(row);
  }

  const dispatchRow = approvalBatchDispatchRow(created);
  if (!dispatchRow || !service.app.services?.['agent-configs']) return;
  try {
    await service.app.service('agent-configs').dispatchCreatedMessage(dispatchRow);
  } catch (err) {
    logger.error(
      { err: err.message, sessionId },
      'Failed to dispatch approval replies to agent SDK'
    );
  }
}

/** Flush the oldest queued turn message for this session and agent. */
export async function flushNextQueuedTurn(service, sessionId, agentId) {
  if (agentId == null) return;
  const db = service.app.get('db');
  const ready = await service.prepareQueuedTurnFlush(sessionId, agentId);
  if (!ready) return;
  const queued = await db('queued_messages')
    .where({ session_id: sessionId, kind: 'turn', agent_id: agentId })
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .first();
  if (!queued) return;
  await service.releaseQueuedTurn(queued, ready.agentRow);
}

export async function prepareQueuedTurnFlush(service, sessionId, agentId) {
  const db = service.app.get('db');
  const session = await db('sessions').where({ id: sessionId }).first();
  const agentRow = await db('agents').where({ id: agentId, session_id: sessionId }).first();
  if (!agentRow) return null;
  if (session) {
    await patchAgentInternal(
      service.app,
      agentRow.id,
      { active_turn_id: null },
      session.user_id
    ).catch(() => {});
  }
  return { agentRow };
}

export async function releaseQueuedTurn(
  service,
  queued,
  agentRow,
  { skipAgentDispatch = false, skipTurnQueue = false, batchTurnId = null } = {}
) {
  await service.app.service('queued-messages').remove(queued.id, {
    user: { id: queued.user_id },
  });
  const rowSubtype = queuedTurnRowSubtype(queued.message_json);
  const params = { user: { id: queued.user_id } };
  if (skipAgentDispatch) params._skipAgentDispatch = true;
  if (skipTurnQueue) params._skipTurnQueue = true;
  if (batchTurnId != null) params._approvalBatchTurnId = batchTurnId;
  const originQueuedId =
    queued.origin_queued_message_id != null ? queued.origin_queued_message_id : queued.id;
  return service.app.service('messages').create(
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
