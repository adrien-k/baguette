import { ARCHIVED_STATUS, ARCHIVING_STATUS } from './session-status.js';

import logger from '../../logger.js';

import { DEBOUNCE_DELAY_MS } from '../session-activity.js';
import { messageCountsAsSessionActivity } from '../../../shared/session-activity-message.js';

/** Wire `messages` create events → `last_activity_at` (call after all services register). */
export function registerActivityMessageListeners(service, app) {
  if (service._sessionActivityListenersRegistered) return;
  service._sessionActivityListenersRegistered = true;
  service.app = app;
  const onCreated = (data) => service._bumpLastActivityOnMessageCreated(data);
  app.service('messages').on('created', onCreated);
}

export function _bumpLastActivityOnMessageCreated(service, message) {
  const sessionId = message?.session_id;
  if (!sessionId) return;
  if (!messageCountsAsSessionActivity(message)) return;
  const lastBumpMs = service._sessionActivityLastBumpMs[sessionId];
  if (lastBumpMs != null && Date.now() - lastBumpMs < DEBOUNCE_DELAY_MS) return;
  service._sessionActivityLastBumpMs[sessionId] = Date.now();
  void service.onActivity(sessionId).catch((err) => {
    logger.warn({ sessionId, err: err.message }, 'Failed to bump session last_activity_at');
  });
}

/** Updates `last_activity_at` for a non-archived session (throttled via message create listeners). */
export async function onActivity(service, sessionOrId) {
  const db = service.app.get('db');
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
  await service.patch(
    session.id,
    { last_activity_at },
    { provider: undefined, user: { id: session.user_id } }
  );
}
