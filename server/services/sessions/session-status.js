/**
 * Sent to an agent whose turn was cut short by a server restart. The transcript is resumed, but
 * the last turn may have stopped anywhere — mid tool call, mid edit — so the agent is asked to
 * re-check the working tree rather than trust what it remembers writing.
 */
export const RESTART_PROMPT =
  'The Baguette server restarted and interrupted your previous turn before it finished. ' +
  'Check the current state of the working tree (any edit or command you had started may or may ' +
  'not have completed), then continue the task from where you left off.';

export const PROVISIONING_STATUS = 'provisioning';

export const ARCHIVING_STATUS = 'archiving';

export const ARCHIVED_STATUS = 'archived';
