import { appendFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DATA_DIR, resolveDataDirRelativePath } from '../config.js';

/**
 * @param {{ sessionId: number; sessionPath?: string | null; channel: 'chat' | 'review'; turnId: number }} opts
 */
export function agentEventLogPath({ sessionId, sessionPath, channel, turnId }) {
  const absolute = sessionPath ? resolveDataDirRelativePath(sessionPath) : null;
  let sessionDir = join(DATA_DIR, 'agent-events', String(sessionId));
  if (absolute && basename(absolute) === 'worktree') sessionDir = dirname(absolute);
  else if (absolute) sessionDir = absolute;
  return join(sessionDir, 'agent-events', `${channel}-${turnId}.jsonl`);
}

/**
 * @param {string} filePath
 * @param {unknown} event
 */
export async function appendAgentEvent(filePath, event) {
  await mkdir(dirname(filePath), { recursive: true });
  await appendFile(
    filePath,
    `${JSON.stringify({ at: new Date().toISOString(), event })}\n`,
    'utf8'
  );
}
