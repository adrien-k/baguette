import { BadRequest, NotFound } from 'feathers/errors';
import {
  BAGUETTE_REVIEW_LATEST_TITLE,
  buildReviewLatestChangesContent,
} from '../../../shared/review-latest-changes-prompt.js';
import { resolveMcpReviewerModel } from '../agent-mcp-model-resolver.js';
import { notifyParentAgentIds, upsertReviewNotifyObserver } from '../agents-db.js';
import { assertReviewNotInProgress, assertReviewNotifyObserver } from '../review-mcp.js';

/** Skip the calling agent (and this call's notify_parent observer) on the review prompt ping. */
function reviewCallerExcludeIds(observerAgentId, callerAgentId) {
  const ids = [];
  for (const id of [observerAgentId, callerAgentId]) {
    if (!Number.isFinite(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids;
}

/**
 * Drop an existing reviewer thread so a new review can start.
 * Same removal the UI uses for "Clear reviewer chat" (`agents.remove`).
 */
async function clearReviewerChat(service, reviewer, params) {
  await service.remove(reviewer.id, { user: params.user, provider: 'rest' });
}

export async function stashReviewerCreateExtras(context) {
  if (!context.params?.provider) return context;
  if (context.data?.extra_prompt !== undefined) {
    context.params._reviewerCreateExtras = { extra_prompt: context.data.extra_prompt };
    delete context.data.extra_prompt;
  }
  return context;
}

export async function startReview(service, data, params) {
  const sessionId = Number(data?.session_id);
  if (!Number.isFinite(sessionId)) throw new BadRequest('session_id is required');
  const session = await service.app.service('sessions').get(sessionId, { user: params.user });
  const db = service.app.get('db');
  const existing = await assertReviewNotInProgress(db, sessionId);
  if (existing && data?.clear_previous_review !== true) {
    throw new BadRequest(
      'Session already has a reviewer; pass clear_previous_review to clear and restart'
    );
  }
  if (existing) {
    await clearReviewerChat(service, existing, params);
  }
  const notifyParent = data.notify_parent === true;
  const observerAgentId = data.observer_agent_id != null ? Number(data.observer_agent_id) : null;
  const callerAgentId = Number(data.caller_agent_id);
  if (notifyParent && !Number.isFinite(observerAgentId)) {
    throw new BadRequest('observer_agent_id is required when notify_parent is true');
  }
  if (notifyParent) {
    await assertReviewNotifyObserver(db, {
      reviewedSessionId: sessionId,
      observerAgentId,
      userId: params.user.id,
    });
  }
  const excludeObserverAgentIds = reviewCallerExcludeIds(observerAgentId, callerAgentId);
  const resolved = await resolveMcpReviewerModel(db, params.user.id);
  const initialPrompt =
    data?.initial_prompt != null ? String(data.initial_prompt).trim() || null : null;
  const extraPrompt = data?.extra_prompt != null ? String(data.extra_prompt).trim() || null : null;
  const agent = await service.create(
    {
      session_id: sessionId,
      agent_type: 'reviewer',
      agent_config_id: resolved.agent_config_id,
      model: resolved.model,
      ...(resolved.model_params != null ? { model_params: resolved.model_params } : {}),
      initial_prompt: initialPrompt,
      ...(extraPrompt != null ? { extra_prompt: extraPrompt } : {}),
    },
    {
      user: params.user,
      provider: 'rest',
      ...(notifyParent ? { _reviewObserverAgentId: observerAgentId } : {}),
      ...(excludeObserverAgentIds.length
        ? { _excludeObserverAgentIds: excludeObserverAgentIds }
        : {}),
    }
  );
  const watching = await notifyParentAgentIds(db, [agent.id]);
  return {
    ok: true,
    session_id: sessionId,
    agent_id: agent.id,
    ref: agent.ref,
    status: agent.status,
    agent_sdk: agent.agent_sdk,
    model: agent.model,
    cleared_previous_reviewer: Boolean(existing),
    repo_full_name: session.repo_full_name ?? null,
    notify_parent: watching.has(agent.id),
  };
}

export async function continueReview(service, data, params) {
  const sessionId = Number(data?.session_id);
  if (!Number.isFinite(sessionId)) throw new BadRequest('session_id is required');
  const session = await service.app.service('sessions').get(sessionId, { user: params.user });
  const db = service.app.get('db');
  const reviewer = await assertReviewNotInProgress(db, sessionId);
  if (!reviewer) {
    throw new BadRequest('Start a review first');
  }
  const notifyParent = data.notify_parent === true;
  const observerAgentId = data.observer_agent_id != null ? Number(data.observer_agent_id) : null;
  const callerAgentId = Number(data.caller_agent_id);
  if (notifyParent && !Number.isFinite(observerAgentId)) {
    throw new BadRequest('observer_agent_id is required when notify_parent is true');
  }
  if (notifyParent) {
    await assertReviewNotifyObserver(db, {
      reviewedSessionId: sessionId,
      observerAgentId,
      userId: params.user.id,
    });
    await upsertReviewNotifyObserver(db, {
      agentId: reviewer.id,
      observerAgentId,
    });
  }
  const excludeObserverAgentIds = reviewCallerExcludeIds(observerAgentId, callerAgentId);
  let content = buildReviewLatestChangesContent(session.base_branch);
  const extra =
    data?.additional_instructions != null ? String(data.additional_instructions).trim() : '';
  if (extra) {
    content = `${content}\n\nAdditional instructions:\n${extra}`;
  }
  const messageJson = JSON.stringify({
    type: 'user',
    subtype: 'baguette',
    source: 'baguette',
    title: BAGUETTE_REVIEW_LATEST_TITLE,
    content,
  });
  const result = await service.app.service('messages').create(
    {
      session_id: sessionId,
      type: 'user',
      subtype: 'baguette',
      message_json: messageJson,
      agent_id: reviewer.id,
      agent_sdk: reviewer.agent_sdk,
      model: reviewer.model,
      ...(reviewer.model_params != null ? { model_params: reviewer.model_params } : {}),
      ...(reviewer.agent_config_id != null ? { agent_config_id: reviewer.agent_config_id } : {}),
    },
    {
      user: params.user,
      provider: 'rest',
      ...(excludeObserverAgentIds.length
        ? { _excludeObserverAgentIds: excludeObserverAgentIds }
        : {}),
    }
  );
  const watching = await notifyParentAgentIds(db, [reviewer.id]);
  return {
    ok: true,
    session_id: sessionId,
    agent_id: reviewer.id,
    ref: reviewer.ref,
    queued: result?.queued === true,
    message_id: result?.id ?? null,
    notify_parent: watching.has(reviewer.id),
  };
}

/** After external `agents.create` for a reviewer: observer row, then first turn. */
export async function afterReviewerCreate(context, dispatchReviewerAfterCreate) {
  const agent = context.result;
  if (!agent || agent.agent_type !== 'reviewer' || !context.params?.provider) return context;
  const session = await context.app.get('db')('sessions').where({ id: agent.session_id }).first();
  if (!session) throw new NotFound('Session not found');
  const observerAgentId = context.params._reviewObserverAgentId;
  if (observerAgentId != null) {
    await upsertReviewNotifyObserver(context.app.get('db'), {
      agentId: agent.id,
      observerAgentId: Number(observerAgentId),
    });
  }
  try {
    await dispatchReviewerAfterCreate(
      context.app,
      agent,
      session,
      {
        ...(context.data ?? {}),
        ...(context.params._reviewerCreateExtras ?? {}),
      },
      context.params.user,
      { excludeObserverAgentIds: context.params._excludeObserverAgentIds }
    );
  } catch (err) {
    await context.app.service('agents').remove(agent.id, {
      provider: undefined,
      user: context.params.user,
    });
    throw err;
  }
  context.result = await context.service.get(agent.id, { user: context.params.user });
  return context;
}
