import { loopBaseTitle } from '../../../shared/loop-session-label.js';
import { formatRelativeTime } from './dates.js';

export const WEEKDAYS = [
  { value: 0, label: 'Sun' },
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
];

const ALL_WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6];

export const INTERVAL_PRESETS = [
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 120, label: 'Every 2 hours' },
  { value: 240, label: 'Every 4 hours' },
  { value: 360, label: 'Every 6 hours' },
  { value: 720, label: 'Every 12 hours' },
];

const LEGACY_INTERVAL_LABELS = {
  1440: 'Every day',
  10080: 'Every week',
};

function defaultDaysOfWeek(scheduleType, stored) {
  if (Array.isArray(stored) && stored.length) return stored;
  if (scheduleType === 'daily') return [...ALL_WEEK_DAYS];
  if (scheduleType === 'weekly') return [1, 2, 3, 4, 5];
  return [1, 2, 3, 4, 5];
}

function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Recurrence a brand-new loop starts from, or the stored one when editing. */
export function scheduleFromLoop(loop) {
  const scheduleType = loop?.schedule_type ?? 'interval';
  let timeOfDay = '09:00';
  if (scheduleType === 'interval') {
    if (!loop) timeOfDay = '00:00';
    else if (loop.time_of_day) timeOfDay = loop.time_of_day.slice(0, 5);
    else timeOfDay = '';
  } else if (loop?.time_of_day) {
    timeOfDay = loop.time_of_day.slice(0, 5);
  }
  return {
    schedule_type: scheduleType,
    interval_minutes: Number(loop?.interval_minutes) || 240,
    time_of_day: timeOfDay,
    days_of_week: defaultDaysOfWeek(scheduleType, loop?.days_of_week),
    timezone: loop?.timezone || browserTimezone(),
  };
}

function daysOfWeekPayload(schedule) {
  if (schedule.schedule_type !== 'daily' && schedule.schedule_type !== 'weekly') return null;
  const days = [...schedule.days_of_week].sort((a, b) => a - b);
  if (schedule.schedule_type === 'daily') {
    if (days.length === ALL_WEEK_DAYS.length && ALL_WEEK_DAYS.every((d, i) => days[i] === d)) {
      return null;
    }
    return days.length ? days : null;
  }
  return days;
}

/** The fields the server actually stores for this recurrence, with the unused ones nulled. */
export function schedulePayload(schedule) {
  if (schedule.schedule_type === 'manual') {
    return {
      schedule_type: 'manual',
      interval_minutes: null,
      time_of_day: null,
      days_of_week: null,
      timezone: schedule.timezone,
    };
  }
  const isInterval = schedule.schedule_type === 'interval';
  const timeOfDay = schedule.time_of_day ? schedule.time_of_day.slice(0, 5) : null;
  return {
    schedule_type: schedule.schedule_type,
    interval_minutes: isInterval ? schedule.interval_minutes : null,
    time_of_day: timeOfDay,
    days_of_week: daysOfWeekPayload(schedule),
    timezone: schedule.timezone,
  };
}

/**
 * Whether the edit form should copy schedule / create-new-branch from the server record.
 * Skip when the user has already changed those controls, or when this record was already applied.
 */
export function shouldHydrateLoopScheduleFields({ recordKey, lastHydratedKey, dirty }) {
  if (!recordKey) return false;
  if (dirty) return false;
  return lastHydratedKey !== recordKey;
}

export function loopScheduleHydrationKey(loop) {
  if (!loop?.id) return '';
  return [
    loop.id,
    loop.updated_at ?? '',
    loop.schedule_type ?? '',
    loop.interval_minutes ?? '',
    loop.time_of_day ?? '',
    JSON.stringify(loop.days_of_week ?? null),
    loop.timezone ?? '',
    loop.create_new_branch ? '1' : '0',
  ].join(':');
}

export function isScheduleComplete(schedule) {
  if (schedule.schedule_type === 'manual') return true;
  if (schedule.schedule_type === 'interval') return !!schedule.interval_minutes;
  if (!schedule.time_of_day) return false;
  const needsDays = schedule.schedule_type === 'weekly' || schedule.schedule_type === 'daily';
  return !needsDays || schedule.days_of_week.length > 0;
}

export function formatInterval(minutes) {
  const preset = INTERVAL_PRESETS.find((p) => p.value === minutes);
  if (preset) return preset.label.toLowerCase();
  if (LEGACY_INTERVAL_LABELS[minutes]) return LEGACY_INTERVAL_LABELS[minutes].toLowerCase();
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `every ${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `every ${minutes} minutes`;
}

/** Human summary of a loop's recurrence, e.g. "Every 2 hours" or "Mon, Wed at 09:00 (UTC)". */
export function describeSchedule(loop) {
  if (!loop?.schedule_type) return '';
  if (loop.schedule_type === 'manual') return 'Manually';
  const tz = loop.timezone && loop.timezone !== 'UTC' ? ` (${loop.timezone})` : ' (UTC)';
  if (loop.schedule_type === 'interval') {
    const text = formatInterval(Number(loop.interval_minutes));
    const base = text.charAt(0).toUpperCase() + text.slice(1);
    if (loop.time_of_day) {
      return `${base} starting at ${loop.time_of_day.slice(0, 5)}${tz}`;
    }
    return base;
  }
  const days = Array.isArray(loop.days_of_week) ? loop.days_of_week : null;
  const dayLabels = days?.length
    ? WEEKDAYS.filter((d) => days.includes(d.value)).map((d) => d.label)
    : null;
  if (loop.schedule_type === 'daily') {
    const when = dayLabels?.length ? dayLabels.join(', ') : 'Daily';
    return `${when} at ${loop.time_of_day}${tz}`;
  }
  return `${dayLabels?.join(', ') || 'No day'} at ${loop.time_of_day}${tz}`;
}

/** Short "in 3h" style countdown for the next scheduled run. */
export function formatCountdown(isoString) {
  if (!isoString) return '';
  const diff = new Date(isoString) - new Date();
  if (diff <= 0) return 'due now';
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  return `in ${days}d`;
}

/** Sidebar and workspace header title for a loop. */
export function loopDisplayTitle(loop) {
  if (!loop) return 'Loop';
  return loopBaseTitle(loop) || 'Loop';
}

/** Loop card subtitle: last run and next run, e.g. "Last 2h ago · Next in 3h". */
export function formatLoopRunSubtitle(loop) {
  if (!loop) return null;
  const parts = [];
  if (loop.last_run_at) {
    const last = formatRelativeTime(loop.last_run_at);
    if (last) parts.push(`last ${last}`);
  }
  if (loop.enabled && loop.next_run_at) {
    const next = formatCountdown(loop.next_run_at);
    if (next) parts.push(`next ${next}`);
  }
  return parts.length ? parts.join(' · ') : null;
}
