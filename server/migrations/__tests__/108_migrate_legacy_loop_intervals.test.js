import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Knex from 'knex';
import { up } from '../108_migrate_legacy_loop_intervals.js';
import {
  LEGACY_DAILY_INTERVAL_MINUTES,
  LEGACY_WEEKLY_INTERVAL_MINUTES,
  coerceLoopTimeOfDay,
  coerceLoopWeekDays,
  migrateLegacyLoopSchedule,
} from '../lib/migrate-legacy-loop-intervals.js';

describe('migrate-legacy-loop-intervals lib', () => {
  it('coerces missing time to 09:00', () => {
    expect(coerceLoopTimeOfDay(null)).toBe('09:00');
    expect(coerceLoopTimeOfDay('bad')).toBe('09:00');
  });

  it('keeps HH:MM time of day', () => {
    expect(coerceLoopTimeOfDay('14:30:00')).toBe('14:30');
  });

  it('defaults weekly days to Mon–Fri', () => {
    expect(coerceLoopWeekDays(null)).toEqual([1, 2, 3, 4, 5]);
  });

  it('maps 1440-minute interval to daily', () => {
    expect(
      migrateLegacyLoopSchedule({
        schedule_type: 'interval',
        interval_minutes: LEGACY_DAILY_INTERVAL_MINUTES,
        time_of_day: null,
      })
    ).toEqual({
      schedule_type: 'daily',
      interval_minutes: null,
      time_of_day: '09:00',
      days_of_week: null,
    });
  });

  it('maps 10080-minute interval to weekly', () => {
    const patch = migrateLegacyLoopSchedule({
      schedule_type: 'interval',
      interval_minutes: LEGACY_WEEKLY_INTERVAL_MINUTES,
      days_of_week: JSON.stringify([0, 6]),
    });
    expect(patch).toEqual({
      schedule_type: 'weekly',
      interval_minutes: null,
      time_of_day: '09:00',
      days_of_week: JSON.stringify([0, 6]),
    });
  });

  it('ignores other interval lengths', () => {
    expect(
      migrateLegacyLoopSchedule({ schedule_type: 'interval', interval_minutes: 240 })
    ).toBeNull();
  });
});

describe('108_migrate_legacy_loop_intervals', () => {
  let db;

  beforeEach(async () => {
    db = Knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('loops', (t) => {
      t.increments('id').primary();
      t.string('schedule_type').notNullable();
      t.integer('interval_minutes');
      t.string('time_of_day');
      t.text('days_of_week');
      t.string('timezone').notNullable().defaultTo('UTC');
      t.boolean('enabled').notNullable().defaultTo(true);
      t.timestamp('next_run_at');
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function insertLoop(overrides) {
    const [id] = await db('loops').insert({
      schedule_type: 'interval',
      interval_minutes: LEGACY_DAILY_INTERVAL_MINUTES,
      enabled: true,
      timezone: 'UTC',
      ...overrides,
    });
    return id;
  }

  it('migrates legacy daily interval rows and recomputes next_run_at', async () => {
    const id = await insertLoop({ time_of_day: '08:15', next_run_at: null });
    const otherId = await insertLoop({
      interval_minutes: 120,
      time_of_day: null,
    });

    await up(db);

    const migrated = await db('loops').where({ id }).first();
    expect(migrated.schedule_type).toBe('daily');
    expect(migrated.interval_minutes).toBeNull();
    expect(migrated.time_of_day).toBe('08:15');
    expect(migrated.days_of_week).toBeNull();
    expect(migrated.next_run_at).not.toBeNull();

    const untouched = await db('loops').where({ id: otherId }).first();
    expect(untouched.schedule_type).toBe('interval');
    expect(untouched.interval_minutes).toBe(120);
  });

  it('migrates legacy weekly interval and clears next_run_at when disabled', async () => {
    const id = await insertLoop({
      interval_minutes: LEGACY_WEEKLY_INTERVAL_MINUTES,
      enabled: false,
      next_run_at: new Date().toISOString(),
    });

    await up(db);

    const row = await db('loops').where({ id }).first();
    expect(row.schedule_type).toBe('weekly');
    expect(row.days_of_week).toBe(JSON.stringify([1, 2, 3, 4, 5]));
    expect(row.next_run_at).toBeNull();
  });
});
