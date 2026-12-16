import { isTaskRunTimerActive } from '../../../shared/task-status.js';

function parseIsoDate(isoString) {
  if (!isoString) return null;
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Wall-clock run time from `started_at` until exit (or `now` while running). */
export function getTaskRunDurationMs(task, now = Date.now()) {
  const startedAt = task?.started_at ?? task?.startedAt;
  if (!startedAt) return null;
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return null;

  const exitedAt = task?.exited_at ?? task?.exitedAt;
  let end = null;
  if (isTaskRunTimerActive(task?.status)) end = now;
  else if (exitedAt) end = new Date(exitedAt).getTime();
  if (end == null || Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

export function formatTaskDuration(ms) {
  if (ms == null || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function isSameLocalCalendarDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Short time of day (e.g. chat message headers); includes date when not today. */
export function formatMessageTime(isoString, now = new Date()) {
  const date = parseIsoDate(isoString);
  if (!date) return '';
  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (isSameLocalCalendarDay(date, now)) return time;
  const datePart = date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });
  return `${datePart}, ${time}`;
}

/** Full local date and time (e.g. timestamp tooltips). */
export function formatMessageDateTimeTooltip(isoString) {
  const date = parseIsoDate(isoString);
  if (!date) return isoString ? String(isoString) : '';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Browser UTC offset as "UTC", "UTC+1", "UTC-5" or "UTC+5:30" for the given instant. */
function formatUtcOffset(date) {
  const minutes = -date.getTimezoneOffset();
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/** Absolute time in the browser's timezone with its offset: "Nov 18, 9:10 PM UTC+1". */
export function formatDateTimeWithZone(isoString) {
  const date = parseIsoDate(isoString);
  if (!date) return '';
  const local = date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${local} ${formatUtcOffset(date)}`;
}

/** Month, day, and time without year (commits, scheduled messages). */
export function formatMonthDayTime(isoString) {
  const date = parseIsoDate(isoString);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeTime(isoString) {
  const date = parseIsoDate(isoString);
  if (!date) return '';
  const now = new Date();
  const diff = now - date;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Dashboard session list: "active 2h ago", "active just now", … */
export function formatSessionActiveLabel(isoString) {
  const rel = formatRelativeTime(isoString);
  return rel ? `active ${rel}` : '';
}

/** Compact sidebar-row label: now, 49m, 3h, 2d, then "Mar 4". */
export function formatCompactRelativeTime(isoString) {
  const date = parseIsoDate(isoString);
  if (!date) return '';
  const mins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
