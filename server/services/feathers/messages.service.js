import { KnexService } from '@feathersjs/knex';
import logger from '../../logger.js';
import { requireUser, scopeBySessionUser } from './hooks.js';
import { attachMessageAuthors, requireOwnSessionForWrite } from './shared-access.js';
import { MESSAGES_PAGINATE } from '../../config.js';
import { assignTurnOnUserMessageCreate } from '../../../shared/turn-assignment.js';
import {
  isApprovalResponseMessage,
  queuesWhileAwaitingApproval,
} from '../../../shared/turn-model.js';
import { scopeAgentDefaultFind, requireMessageIdentity } from './message-identity.js';
import { agentSdkTurnStillOpen } from '../active-agent-session.js';
import { getAgentById } from '../agents-db.js';
import {
  isObserverVisibleUserMessage,
  mcpSenderAgentId,
  notifyAgentObserversOfUserMessage,
} from '../agent-observers-notify.js';
import { rejectNonMcpMessageToSubagentBuilder } from '../agent-subagent-messages.js';
import { primeReviewerUserMessageCreate } from '../reviewer-turn-prime.js';
import {
  copyNotifyParentAgentId,
  copyOriginQueuedMessageId,
  copyParentTurnId,
} from '../message-notify-parent.js';
import { ARCHIVE_RETAINED_MESSAGE_TYPES, planAssistantArchiveEdits } from '../session-archive.js';
import { sessionFileIdsFromUserPayload } from '../../../shared/session-files.js';
import { linkSessionFilesToOriginMessage } from '../session-file-from-message.js';

/**
 * Drop non-chat rows and strip thinking blocks. Knex writes stay in this service.
 * @param {import('knex').Knex} db
 * @param {number|string} sessionId
 */
export async function trimSessionMessagesInDb(db, sessionId) {
  await db('session_messages')
    .where({ session_id: sessionId })
    .whereNotIn('type', ARCHIVE_RETAINED_MESSAGE_TYPES)
    .delete();

  const assistantRows = await db('session_messages')
    .where({ session_id: sessionId, type: 'assistant' })
    .select('id', 'message_json');

  const plan = planAssistantArchiveEdits(assistantRows);
  if (plan.deleteIds.length) {
    await db('session_messages').whereIn('id', plan.deleteIds).delete();
  }
  for (const update of plan.updates) {
    await db('session_messages').where({ id: update.id }).update({
      message_json: update.message_json,
    });
  }
}

/**
 * Messages service (table: session_messages). Scoped by session; access restricted to sessions owned by params.user.
 */
class MessagesService extends KnexService {
  /** Internal archive trim. Not listed in external service methods. */
  async trimForArchive(sessionId) {
    return trimSessionMessagesInDb(this.options.Model, sessionId);
  }
}

export function registerMessagesService(app, path = 'messages') {
  const options = {
    Model: app.get('db'),
    name: 'session_messages',
    id: 'id',
    paginate: MESSAGES_PAGINATE,
  };
  app.use(path, new MessagesService(options));
  app.service(path).hooks(messagesHooks);
}

function extractForceParam(context) {
  if (context.data?.force) {
    context.params._force = true;
    delete context.data.force;
  }
  return context;
}

async function queueTurnMessage(context) {
  const queued = await context.app.service('queued-messages').create(
    {
      session_id: context.data.session_id,
      message_json: context.data.message_json,
      kind: 'turn',
      agent_id: context.data.agent_id,
      agent_sdk: context.data.agent_sdk,
      model: context.data.model,
      ...(context.data.model_params != null ? { model_params: context.data.model_params } : {}),
      ...(context.data.agent_config_id != null
        ? { agent_config_id: context.data.agent_config_id }
        : {}),
      ...copyNotifyParentAgentId(context.data),
      ...copyOriginQueuedMessageId(context.data),
      ...copyParentTurnId(context.data),
    },
    { user: context.params.user }
  );
  context.result = { queued: true, queued_message_id: queued.id };
  return context;
}

function parsedUserMessage(data) {
  try {
    return JSON.parse(data?.message_json || '{}');
  } catch {
    return null;
  }
}

/** True when this create will be stored on the turn queue instead of starting a turn now. */
async function shouldQueueTurnMessage(context) {
  if (context.data?.type !== 'user') return false;
  if (context.params._force || context.params._skipTurnQueue) return false;

  const parsed = parsedUserMessage(context.data);
  const approvalResponse = isApprovalResponseMessage(parsed);
  const holdForApproval = queuesWhileAwaitingApproval(parsed);
  // Internal creates (no provider) dispatch immediately, except:
  // - approval replies, which queue while the approving turn is still open
  //   and start a turn as soon as it has ended
  // - MCP and Baguette messages (cross-session or same-session), which queue while
  //   the agent is awaiting approval so they do not clear that wait. A running
  //   turn still accepts them inline.
  if (!context.params?.provider && !approvalResponse && !holdForApproval) return false;

  const db = context.app.get('db');
  const session = await db('sessions').where({ id: context.data.session_id }).first();
  if (!session) return false;

  const agentId = context.data.agent_id;
  const agent = agentId ? await getAgentById(db, agentId) : null;
  if (!agent) return false;

  if (holdForApproval && agent.status === 'approval' && !approvalResponse) return true;

  if (!context.params?.provider && !approvalResponse) return false;

  const queueable =
    agent.status === 'running' ||
    (session.status === 'provisioning' &&
      (agent.agent_type === 'builder' || agent.agent_type === 'subagent'));
  if (queueable) return true;

  if (approvalResponse && (await agentSdkTurnStillOpen(context.app, agent))) return true;
  return false;
}

async function queueIfRunning(context) {
  if (!(await shouldQueueTurnMessage(context))) return context;
  return queueTurnMessage(context);
}

async function afterCreateLinkSessionFiles(context) {
  if (!context.result || context.result.queued) return context;
  if (context.result.type !== 'user') return context;
  const ids = sessionFileIdsFromUserPayload(parsedUserMessage(context.result));
  if (!ids.length) return context;
  try {
    await linkSessionFilesToOriginMessage(context.app, {
      sessionId: context.result.session_id,
      messageId: context.result.id,
      fileIds: ids,
      user: context.params.user,
    });
  } catch (err) {
    logger.warn(
      { err: err?.message, sessionId: context.result.session_id, messageId: context.result.id },
      'Failed to link session files to origin message'
    );
  }
  return context;
}

async function afterCreateNotifySessions(context) {
  if (!context.result || context.result.queued) return context;
  const message = context.params._force ? { ...context.result, force: true } : context.result;
  await context.app.service('sessions').onMessageCreated(message);
  return context;
}

async function afterCreateDispatchAgent(context) {
  if (!context.result || context.result.queued) return context;
  if (context.result.type !== 'user') return context;
  if (context.params._skipAgentDispatch) return context;
  if (!context.app.services?.['agent-configs']) return context;
  const row = context.params._force ? { ...context.result, force: true } : context.result;
  try {
    await context.app.service('agent-configs').dispatchCreatedMessage(row);
  } catch (err) {
    logger.error(
      { err: err.message, sessionId: row.session_id },
      'Failed to dispatch user message to agent SDK'
    );
  }
  return context;
}

async function assignTurn(context) {
  if (await shouldQueueTurnMessage(context)) {
    context.params._deferTurnAllocation = true;
  }
  return assignTurnOnUserMessageCreate(context);
}

/** MCP sender plus any caller the create params asked us to skip (review start). */
function excludedObserverIds(params, parsed) {
  const ids = [];
  const senderId = mcpSenderAgentId(parsed);
  if (senderId != null) ids.push(senderId);
  const extra = params?._excludeObserverAgentIds;
  if (!Array.isArray(extra)) return ids;
  for (const raw of extra) {
    const id = Number(raw);
    if (Number.isFinite(id)) ids.push(id);
  }
  return ids;
}

/** Ping watchers so they know a new user message is driving this agent. */
async function afterCreateNotifyAgentObserversOfUserMessage(context) {
  if (!context.result || context.result.queued || context.result.type !== 'user') return context;
  if (context.params._skipObserverNotify) return context;
  const parsed = parsedUserMessage(context.result);
  if (!isObserverVisibleUserMessage(parsed)) return context;

  const agentId = context.result.agent_id;
  if (agentId == null) return context;
  const db = context.app.get('db');
  const agent = await getAgentById(db, agentId);
  if (!agent) return context;
  const session = await db('sessions').where({ id: agent.session_id }).first();
  const userId = session?.user_id ?? context.params.user?.id;
  if (userId == null) return context;

  try {
    await notifyAgentObserversOfUserMessage(context.app, agent, userId, {
      parsed,
      excludeObserverAgentIds: excludedObserverIds(context.params, parsed),
    });
  } catch (err) {
    logger.warn(
      { agentId: agent.id, err: err?.message },
      'Failed to notify agent observers of a user message'
    );
  }
  return context;
}

const messagesHooks = {
  before: {
    all: [requireUser, scopeAgentDefaultFind, scopeBySessionUser],
    create: [
      extractForceParam,
      requireMessageIdentity,
      rejectNonMcpMessageToSubagentBuilder,
      assignTurn,
      queueIfRunning,
      (context) => primeReviewerUserMessageCreate(context.app, context),
    ],
    patch: [requireOwnSessionForWrite],
    update: [requireOwnSessionForWrite],
    remove: [requireOwnSessionForWrite],
  },
  after: {
    find: [attachMessageAuthors],
    get: [attachMessageAuthors],
    create: [
      attachMessageAuthors,
      afterCreateLinkSessionFiles,
      afterCreateNotifySessions,
      afterCreateDispatchAgent,
      afterCreateNotifyAgentObserversOfUserMessage,
    ],
  },
};
