import { createCurrentSessionInfoTool } from '../lib/current-session-info.js';
import { loadIntegrationMetadataForSession } from '../lib/integration-repo-access.js';

export function createCurrentSessionInfoMcpTool(ctx) {
  return createCurrentSessionInfoTool(ctx.getSession, {
    getRepo: ctx.getRepo,
    getToken: ctx.getToken,
    getCallerAgent: async () => ctx.callerAgent ?? null,
    getIntegration: (session) => loadIntegrationMetadataForSession(ctx.db, session),
  });
}
