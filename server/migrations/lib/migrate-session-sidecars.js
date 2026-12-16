import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  SESSION_AGENT_EVENTS_SUBDIR,
  sessionAgentEventsDir,
  sessionFilesDir,
} from '../../services/session-home.js';

const NUMERIC_ID = /^\d+$/;

async function listNumericChildDirs(root) {
  let dirents;
  try {
    dirents = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return dirents
    .filter(
      (entry) => !entry.isSymbolicLink() && entry.isDirectory() && NUMERIC_ID.test(entry.name)
    )
    .map((entry) => ({ id: Number(entry.name), path: path.join(root, entry.name) }));
}

async function moveEntry(from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await rename(from, to);
    return;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      await rm(from, { recursive: true, force: true });
      return;
    }
  }
  try {
    await copyFile(from, to);
    await rm(from, { force: true });
  } catch {
    await rm(from, { recursive: true, force: true });
  }
}

async function moveDirContents(fromDir, toDir, { flattenNestedAgentEvents = false } = {}) {
  let dirents;
  try {
    dirents = await readdir(fromDir, { withFileTypes: true });
  } catch {
    return;
  }
  await mkdir(toDir, { recursive: true });
  for (const entry of dirents) {
    const from = path.join(fromDir, entry.name);
    if (
      flattenNestedAgentEvents &&
      entry.isDirectory() &&
      entry.name === SESSION_AGENT_EVENTS_SUBDIR
    ) {
      await moveDirContents(from, toDir);
      await rm(from, { recursive: true, force: true }).catch(() => {});
      continue;
    }
    const to = path.join(toDir, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      await moveDirContents(from, to);
      await rm(from, { recursive: true, force: true }).catch(() => {});
      continue;
    }
    await moveEntry(from, to);
  }
}

/**
 * Move leftover `session-files/<id>` and `agent-events/<id>` trees into each
 * session home. Only touches ids that exist in this database (so in-memory
 * test migrations do not rewrite the host data dir). Archived rows keep their
 * leftovers only if the session still exists — they move into the session home
 * so later orphan prune can remove them.
 *
 * @param {import('knex').Knex} db
 * @param {string} dataDir
 */
export async function migrateSessionSidecarDirs(db, dataDir) {
  if (!dataDir) return { moved_files: 0, moved_events: 0 };

  const sessionsRoot = path.join(dataDir, 'session-files');
  const eventsRoot = path.join(dataDir, 'agent-events');
  const fileDirs = await listNumericChildDirs(sessionsRoot);
  const eventDirs = await listNumericChildDirs(eventsRoot);

  const ids = new Set([...fileDirs.map((row) => row.id), ...eventDirs.map((row) => row.id)]);
  if (ids.size === 0) return { moved_files: 0, moved_events: 0 };

  const sessionRows = await db('sessions')
    .whereIn('id', [...ids])
    .select('id', 'session_path', 'is_global');
  const byId = new Map(sessionRows.map((row) => [Number(row.id), row]));

  let movedFiles = 0;
  let movedEvents = 0;

  for (const dir of fileDirs) {
    const session = byId.get(dir.id);
    if (!session) continue;
    const dest = sessionFilesDir(session, dataDir);
    if (!dest) continue;
    await moveDirContents(dir.path, dest);
    await rm(dir.path, { recursive: true, force: true }).catch(() => {});
    movedFiles += 1;
  }

  for (const dir of eventDirs) {
    const session = byId.get(dir.id);
    if (!session) continue;
    const dest = sessionAgentEventsDir(session, dataDir);
    if (!dest) continue;
    await moveDirContents(dir.path, dest, { flattenNestedAgentEvents: true });
    await rm(dir.path, { recursive: true, force: true }).catch(() => {});
    movedEvents += 1;
  }

  return { moved_files: movedFiles, moved_events: movedEvents };
}
