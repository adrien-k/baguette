import {
  ARCHIVED_STATUS,
  ARCHIVING_STATUS,
  PROVISIONING_STATUS,
  RESTART_PROMPT,
} from './session-status.js';
import { failSessionProvisioning } from './session-lifecycle.js';

import logger from '../../logger.js';

import {
  agentServicePathForSession,
  getAgentServiceForAgent,
  getAgentServiceForSession,
} from '../agent-session-routing.js';

import { isBuilderAgentAwaitingUser } from '../agent-awaiting-user.js';
import { getPrimaryBuilderAgent } from '../agents-db.js';
import { patchAgentInternal } from '../feathers/agents.service.js';

import { getReviewAgentTurn } from '../review-agent-turn.js';

import { sessionMessageIdentity } from '../feathers/message-create-fields.js';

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
export async function restartInterruptedSessions(service) {
  const db = service.app.get('db');
  const counts = {
    restarted: 0,
    stopped: 0,
    failed: 0,
    childrenRestarted: 0,
    childrenStopped: 0,
  };
  await service._abandonUnfinishedProvisioning(counts);
  await service._completeInterruptedArchives(counts);
  await service._repairArchivedSessionStatus();
  // Capture interrupted children before anything is resumed: the snapshot drives both
  // the primary's restart prompt and the settle pass, and keeps children spawned by
  // resumed primaries out of scope.
  const staleChildren = await service._listStaleChildAgents();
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
      if (await service._restartInterruptedSession(session, { staleChildren })) counts.restarted++;
      else {
        // Not resumable — also clear the primary's stale `running` status so tied-session
        // loops and queued messages are not blocked by a turn that no process is running.
        await service._forceStopPrimaryBuilder(session.id, session.user_id);
        counts.stopped++;
      }
    } catch (err) {
      // Recovery is best-effort per session — one bad session must not strand the others.
      counts.failed++;
      logger.error({ err, sessionId: session.id }, 'Failed to recover interrupted session');
      await service.app
        .service('sessions')
        .patch(session.id, { status: 'stopped' }, { user: { id: session.user_id } })
        .catch(() => {});
      await service._forceStopPrimaryBuilder(session.id, session.user_id).catch(() => {});
    }
  }
  await service._settleStaleChildAgents(staleChildren, counts);
  if (interrupted.length > 0 || staleChildren.length > 0) {
    logger.info(counts, 'Recovered interrupted session(s) on startup');
  }

  await service._resumeInterruptedReviews();

  return counts;
}

/**
 * Restart a single interrupted session. Returns true if it was resumed, false if it was
 * only marked stopped (nothing to resume from).
 */
export async function _restartInterruptedSession(service, partial, { staleChildren = [] } = {}) {
  const session = await service.app.get('db')('sessions').where({ id: partial.id }).first();
  if (!session) return false;
  const userParams = { user: { id: session.user_id } };
  const builder = await getPrimaryBuilderAgent(service.app.get('db'), session.id);
  if (!builder) return false;
  const agentServicePath = await agentServicePathForSession(service.app, session);
  const resumable = await service.app
    .service(agentServicePath)
    .isInterruptedSessionResumable(session, { agent: builder });

  if (!resumable) {
    // Nothing was ever persisted on the agent side, so there is no transcript to pick up —
    // the user has to re-send.
    await service._stopInterruptedSession(session.id, userParams, 'session was stopped');
    return false;
  }

  const restartPrompt =
    RESTART_PROMPT +
    (await service._childRestartNote(
      session,
      staleChildren.filter((child) => child.session_id === session.id)
    ));

  await service._postStatusMessage(session.id, userParams, 'Server restarted — resuming session');
  try {
    const created = await service.app.service('messages').create(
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
    const resumeAgent = await getAgentServiceForSession(service.app, session, {
      agentId: builder.id,
    });
    if (resumeAgent?.handleMessageCreated) {
      await resumeAgent.handleMessageCreated(created);
    }
  } catch (err) {
    // The dispatch above flips the session back to `running`; leaving it there would show a
    // live session with no agent behind it, so fall back to the stopped path.
    logger.error({ err, sessionId: session.id }, 'Failed to resume interrupted session');
    await service._stopInterruptedSession(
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
export async function _abandonUnfinishedProvisioning(service, counts) {
  const db = service.app.get('db');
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
        service.app,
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
export async function _repairArchivedSessionStatus(service) {
  const db = service.app.get('db');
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
export async function _listStaleChildAgents(service) {
  const db = service.app.get('db');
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
export async function _childAgentResumable(service, session, child) {
  try {
    const agentService = await getAgentServiceForAgent(service.app, child);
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
export async function _childRestartNote(service, session, children) {
  if (!children.length) return '';
  const lines = [];
  for (const child of children) {
    const label = child.ref != null ? `#${child.ref} "${child.name}"` : `"${child.name}"`;
    const resumable = await service._childAgentResumable(session, child);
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
export async function _settleStaleChildAgents(service, staleChildren, counts) {
  for (const child of staleChildren) {
    try {
      const session = await service.app
        .get('db')('sessions')
        .where({ id: child.session_id })
        .first();
      const primary = session
        ? await getPrimaryBuilderAgent(service.app.get('db'), session.id)
        : null;
      if (isBuilderAgentAwaitingUser(primary)) {
        continue;
      }
      const dispatchable =
        session && !session.archived_at && !(session.repo_full_name && !session.session_path);
      if (!dispatchable || !(await service._childAgentResumable(session, child))) {
        await service._stopChildAgent(child);
        counts.childrenStopped++;
        continue;
      }
      await service._restartChildAgent(session, child);
      counts.childrenRestarted++;
    } catch (err) {
      logger.error({ err, agentId: child.id }, 'Failed to settle stale child agent on startup');
    }
  }
}

export async function _stopChildAgent(service, child) {
  await service.app
    .get('db')('agents')
    .where({ id: child.id })
    .update({ status: 'stopped', active_turn_id: null });
}

/** Same injection pattern as the primary restart: persist the nudge, then dispatch manually. */
export async function _restartChildAgent(service, session, child) {
  const userParams = { user: { id: session.user_id } };
  const created = await service.app.service('messages').create(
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
  const childService = await getAgentServiceForAgent(service.app, child);
  if (typeof childService?.handleMessageCreated === 'function') {
    await childService.handleMessageCreated(created);
  }
}

/**
 * Archive was waiting on worktree cleanup when the process died. Finish wiping
 * the worktree and set `archived_at` / `archived` status.
 */
export async function _completeInterruptedArchives(service, counts) {
  const db = service.app.get('db');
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
      await service._finalizeRemoval(session.id);
      counts.stopped++;
    } catch (err) {
      counts.failed++;
      logger.error({ err, sessionId: session.id }, 'Failed to complete interrupted archive');
    }
  }
}

export async function _stopInterruptedSession(service, sessionId, userParams, reason) {
  // `can_continue` drives the chat's one-click Continue button — the manual fallback for
  // everything auto-restart could not pick up itself.
  await service._postStatusMessage(sessionId, userParams, `Server restarted — ${reason}`, {
    can_continue: true,
  });
  await service.app.service('sessions').patch(sessionId, { status: 'stopped' }, userParams);
  await service._forceStopPrimaryBuilder(sessionId, userParams.user?.id);
}

/**
 * Clear a primary builder's stale in-turn status left behind by a restart. Without this the
 * agent row stays `running` forever: tied-session loops skip every occurrence ("Previous run
 * was still in progress"), and queued messages never dispatch. No-ops unless the builder is
 * actually marked in-turn, so freshly resumed turns are untouched.
 */
export async function _forceStopPrimaryBuilder(service, sessionId, userId) {
  const builder = await getPrimaryBuilderAgent(service.app.get('db'), sessionId);
  if (!builder || (builder.status !== 'running' && builder.status !== 'approval')) return;
  await patchAgentInternal(
    service.app,
    builder.id,
    { status: 'stopped', active_turn_id: null },
    userId
  );
}

export async function _postStatusMessage(
  service,
  sessionId,
  userParams,
  status,
  extra = {},
  agentOverride = null
) {
  const session = await service.app.get('db')('sessions').where({ id: sessionId }).first();
  if (!session) return null;
  const builder = agentOverride || (await getPrimaryBuilderAgent(service.app.get('db'), sessionId));
  if (!builder) return null;
  return service.app.service('messages').create(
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

export async function _resumeInterruptedReviews(service) {
  const reviewTurn = getReviewAgentTurn(service.app);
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
