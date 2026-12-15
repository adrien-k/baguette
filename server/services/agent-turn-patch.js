import { patchAgentInternal } from './feathers/agents.service.js';
import { getAgentById } from './agents-db.js';
import logger from '../logger.js';
import { notifyAgentObservers, notifyMessageParentAgents } from './agent-observers-notify.js';
import { ensureFailedTurnResult } from './agent-error-message.js';
import {
  handleTelegramTurnTerminal,
  startTelegramTyping,
  stopTelegramTyping,
} from './telegram-turn-fallback.js';
import { handleSlackTurnTerminal } from './slack/slack-turn-fallback.js';

export async function setAgentTurnRunning(app, agent, userId) {
  if (!agent?.id) return;
  if (agent.status !== 'running') {
    await patchAgentInternal(app, agent.id, { status: 'running' }, userId);
  }
  try {
    await startTelegramTyping(app, agent);
  } catch (err) {
    logger.warn(
      { agentId: agent.id, err: err?.message },
      'Failed to start Telegram typing indicator'
    );
  }
}

/**
 * Patch an agent to a terminal turn status.
 *
 * `failed` guarantees a `turn_result` error row (explicit text, or the latest
 * already-persisted one) so observers and GetSession can surface the cause.
 *
 * `stopped` does not ping observers. Usage-limit stops and aborts share this status;
 * a manual stop calls `notifyAgentStopped` itself.
 *
 * @param {import('feathers').Application} app
 * @param {object} agent
 * @param {number} userId
 * @param {'completed' | 'failed' | 'stopped' | 'approval'} status
 * @param {{ error_message?: unknown }} [opts]
 */
export async function setAgentTurnTerminal(app, agent, userId, status, { error_message } = {}) {
  if (!agent?.id) return;
  const isTurnEnd = status === 'completed' || status === 'failed';
  const db = app.get('db');
  const row = await getAgentById(db, agent.id);
  const turnId = agent.active_turn_id ?? row?.active_turn_id ?? null;

  const patch = { status, active_turn_id: null };
  let resolvedError = null;
  if (status === 'failed') {
    resolvedError = await ensureFailedTurnResult(
      app,
      {
        ...(row ?? agent),
        active_turn_id: turnId,
      },
      userId,
      error_message
    );
  }

  await patchAgentInternal(app, agent.id, patch, userId);

  const endedTurnId = row?.active_turn_id ?? agent.active_turn_id ?? null;
  if (row && isTurnEnd) {
    try {
      await notifyAgentObservers(app, { ...row, ...patch, error_message: resolvedError }, userId, {
        status,
        turnId: endedTurnId,
      });
    } catch (err) {
      logger.warn(
        { agentId: agent.id, err: err?.message },
        'Failed to notify agent observers of turn end'
      );
    }
    try {
      await notifyMessageParentAgents(
        app,
        { ...row, ...patch, error_message: resolvedError },
        userId,
        { status, turnId: endedTurnId }
      );
    } catch (err) {
      logger.warn(
        { agentId: agent.id, err: err?.message },
        'Failed to notify message parent agents of turn end'
      );
    }
  }

  if (row && (status === 'completed' || status === 'failed' || status === 'approval')) {
    try {
      await handleTelegramTurnTerminal(
        app,
        { ...row, ...patch, error_message: resolvedError },
        userId,
        { status, error_message: resolvedError, active_turn_id: turnId }
      );
    } catch (err) {
      logger.warn(
        { agentId: agent.id, err: err?.message },
        'Failed to run Telegram turn-end fallback'
      );
    }
    if (status === 'approval') {
      try {
        await handleSlackTurnTerminal(
          app,
          { ...row, ...patch, error_message: resolvedError },
          userId,
          { status, error_message: resolvedError, active_turn_id: turnId }
        );
      } catch (err) {
        logger.warn(
          { agentId: agent.id, err: err?.message },
          'Failed to run Slack turn-end fallback'
        );
      }
    }
  } else if (row?.session_id != null || agent?.session_id != null) {
    stopTelegramTyping(row?.session_id ?? agent?.session_id);
  }
}

/**
 * Ping watchers that an agent was stopped by hand.
 * `excludeObserverAgentIds` skips ancestors that originated the stop by propagation.
 */
export async function notifyAgentStopped(app, agent, userId, { excludeObserverAgentIds } = {}) {
  if (!agent?.id) return;
  try {
    const stopped = { ...agent, status: 'stopped', active_turn_id: null };
    await notifyAgentObservers(app, stopped, userId, {
      status: 'stopped',
      excludeObserverAgentIds,
    });
    await notifyMessageParentAgents(app, stopped, userId, {
      status: 'stopped',
      turnId: agent.active_turn_id ?? null,
    });
  } catch (err) {
    logger.warn(
      { agentId: agent.id, err: err?.message },
      'Failed to notify agent observers of manual stop'
    );
  }
}

export async function setAgentActiveTurnId(app, agent, userId, turnId) {
  if (!agent?.id || turnId == null) return;
  await patchAgentInternal(app, agent.id, { active_turn_id: turnId }, userId);
  agent.active_turn_id = turnId;
}

export async function clearAgentActiveTurnId(app, agent, userId) {
  if (!agent?.id) return;
  await patchAgentInternal(app, agent.id, { active_turn_id: null }, userId);
  agent.active_turn_id = null;
}
