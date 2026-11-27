import { computeNextRun, parseDaysOfWeek } from '../services/loop-schedule.js';
import {
  LEGACY_DAILY_INTERVAL_MINUTES,
  LEGACY_WEEKLY_INTERVAL_MINUTES,
  migrateLegacyLoopSchedule,
} from './lib/migrate-legacy-loop-intervals.js';

function loopScheduleRow(row) {
  return {
    schedule_type: row.schedule_type,
    interval_minutes: row.interval_minutes,
    time_of_day: row.time_of_day,
    days_of_week: parseDaysOfWeek(row.days_of_week),
    timezone: row.timezone,
  };
}

export async function up(knex) {
  const rows = await knex('loops')
    .where({ schedule_type: 'interval' })
    .whereIn('interval_minutes', [LEGACY_DAILY_INTERVAL_MINUTES, LEGACY_WEEKLY_INTERVAL_MINUTES])
    .select('*');

  const nowMs = Date.now();
  for (const row of rows) {
    const patch = migrateLegacyLoopSchedule(row);
    if (!patch) continue;

    const merged = { ...row, ...patch };
    if (row.enabled) {
      patch.next_run_at = computeNextRun(loopScheduleRow(merged), nowMs);
    } else {
      patch.next_run_at = null;
    }

    await knex('loops').where({ id: row.id }).update(patch);
  }
}

export async function down() {
  // Non-reversible: we cannot distinguish migrated rows from loops created as daily/weekly.
}
