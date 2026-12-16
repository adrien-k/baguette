import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sessionAgentEventsDir } from './session-home.js';

/**
 * @param {{
 *   sessionId: number;
 *   sessionPath?: string | null;
 *   isGlobal?: boolean;
 *   channel: 'chat' | 'review';
 *   turnId: number;
 * }} opts
 */
export function agentEventLogPath({ sessionId, sessionPath, isGlobal, channel, turnId }) {
  const dir = sessionAgentEventsDir({
    id: sessionId,
    session_path: sessionPath,
    is_global: isGlobal,
  });
  return join(dir, `${channel}-${turnId}.jsonl`);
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
