import { BadRequest } from 'feathers/errors';
import { applyCreateSessionApproval } from '../create-session-approval.js';
import { applyRequestMcpServerApproval } from '../request-mcp-server-approval.js';

import { resolveMcpActionApproval as applyResolvedMcpActionApproval } from '../session-action-approval.js';

export async function resolveMcpActionApproval(service, data, params) {
  const session = params.resolvedSession;
  const requestId = data?.request_id;
  const decision = data?.decision;
  if (!requestId || typeof requestId !== 'string') {
    throw new BadRequest('request_id is required');
  }
  if (decision !== 'accept' && decision !== 'deny') {
    throw new BadRequest('decision must be accept or deny');
  }
  return applyResolvedMcpActionApproval(service.app, session, { requestId, decision });
}

export async function respondCreateSessionApproval(service, data, params) {
  const session = params.resolvedSession;
  const requestId = data?.request_id;
  const decision = data?.decision;
  if (!requestId || typeof requestId !== 'string') {
    throw new BadRequest('request_id is required');
  }
  if (decision !== 'approve' && decision !== 'reject') {
    throw new BadRequest('decision must be approve or reject');
  }
  return applyCreateSessionApproval(service.app, session, { requestId, decision });
}

export async function respondRequestMcpServerApproval(service, data, params) {
  const session = params.resolvedSession;
  const requestId = data?.request_id;
  const decision = data?.decision;
  if (!requestId || typeof requestId !== 'string') {
    throw new BadRequest('request_id is required');
  }
  if (decision !== 'approve' && decision !== 'reject') {
    throw new BadRequest('decision must be approve or reject');
  }
  return applyRequestMcpServerApproval(service.app, session, { requestId, decision });
}
