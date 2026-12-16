/**
 * Move `DATA_DIR/session-files/<id>` and `DATA_DIR/agent-events/<id>` into
 * each session home (`…/files`, `…/agent-events`). Down is a no-op.
 */
import { DATA_DIR } from '../config.js';
import { migrateSessionSidecarDirs } from './lib/migrate-session-sidecars.js';

export async function up(knex) {
  await migrateSessionSidecarDirs(knex, DATA_DIR);
}

export async function down() {
  // File layout cannot be restored reliably.
}
