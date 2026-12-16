import { BadRequest, Forbidden } from 'feathers/errors';

import { slackUserHandle, resolveSlackUsernames } from '../slack/slack-users.js';
import { allowedSlackIds, setAllowedSlackIds, slackIdOf } from '../slack/slack-sessions.js';

/** Slack side of a global session session: its owner and the people it listens to besides them. */
export async function sessionSlack(service, _data, params) {
  const session = params.resolvedSession;
  if (!session.integration_id) return { linked: false };
  const integration = await service.app
    .get('db')('integrations')
    .where({ id: session.integration_id })
    .first();
  if (integration?.type !== 'slack') return { linked: false };
  const db = service.app.get('db');
  const slackApp = await service.app.service('admin/slack').get(session.integration_id, {});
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
export async function setSlackAllowedUsers(service, data, params) {
  const session = params.resolvedSession;
  if (!session.integration_id) throw new BadRequest('This session is not a Slack global session');
  const integration = await service.app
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
  const db = service.app.get('db');
  const slackApp = await service.app.service('admin/slack').get(session.integration_id, {});
  const { ids, unknown } = await resolveSlackUsernames(slackApp.bot_token, usernames);
  if (unknown.length) throw new BadRequest(`Unknown Slack users: ${unknown.join(', ')}`);
  const ownerId = await slackIdOf(db, session.integration_id, session.user_id);
  await setAllowedSlackIds(
    db,
    session.id,
    ids.filter((id) => id !== ownerId)
  );
  return service.sessionSlack(data, params);
}
