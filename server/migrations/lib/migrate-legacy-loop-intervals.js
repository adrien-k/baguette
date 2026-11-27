import { parseDaysOfWeek } from '../../services/loop-schedule.js';

export const LEGACY_DAILY_INTERVAL_MINUTES = 1440;
export const LEGACY_WEEKLY_INTERVAL_MINUTES = 10080;
const DEFAULT_TIME_OF_DAY = '09:00';
const DEFAULT_WEEK_DAYS = [1, 2, 3, 4, 5];
const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function coerceLoopTimeOfDay(value) {
  if (typeof value === 'string') {
    const head = value.slice(0, 5);
    if (TIME_OF_DAY_RE.test(head)) return head;
  }
  return DEFAULT_TIME_OF_DAY;
}

export function coerceLoopWeekDays(value) {
  const parsed = parseDaysOfWeek(value);
  if (!parsed?.length) return [...DEFAULT_WEEK_DAYS];
  const days = [...new Set(parsed.map(Number))].filter(
    (d) => Number.isInteger(d) && d >= 0 && d <= 6
  );
  return days.length ? days.sort((a, b) => a - b) : [...DEFAULT_WEEK_DAYS];
}

/**
 * When UI dropped “every day/week” interval presets (#810), existing rows stayed on
 * `schedule_type: interval` with 1440 or 10080 minutes. Map those to daily/weekly cadences.
 *
 * @returns {object | null} fields to persist on `loops`, or null when no change applies
 */
export function migrateLegacyLoopSchedule(loop) {
  if (loop?.schedule_type !== 'interval') return null;
  const minutes = Number(loop.interval_minutes);
  const timeOfDay = coerceLoopTimeOfDay(loop.time_of_day);

  if (minutes === LEGACY_DAILY_INTERVAL_MINUTES) {
    return {
      schedule_type: 'daily',
      interval_minutes: null,
      time_of_day: timeOfDay,
      days_of_week: null,
    };
  }

  if (minutes === LEGACY_WEEKLY_INTERVAL_MINUTES) {
    const days = coerceLoopWeekDays(loop.days_of_week);
    return {
      schedule_type: 'weekly',
      interval_minutes: null,
      time_of_day: timeOfDay,
      days_of_week: JSON.stringify(days),
    };
  }

  return null;
}
