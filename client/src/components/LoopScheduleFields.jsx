import { useId } from 'react';
import {
  WEEKDAYS,
  INTERVAL_PRESETS,
  describeSchedule,
  formatInterval,
} from '../utils/loopSchedule.js';
import { chipOptionClassName } from './LightChipDropdown.jsx';
import TextInput from './TextInput.jsx';
import { INPUT_CLASS, TEXT_FAINT, TEXT_SECONDARY } from '../utils/ui.js';

const SCHEDULE_TABS = [
  { value: 'interval', label: 'Interval' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'manual', label: 'Manually' },
];

/**
 * Recurrence picker shared by the builder form's Loop tab and the edit modal.
 * `schedule` is the flat shape the loops service stores; `onChange` gets a whole new one.
 */
export default function LoopScheduleFields({ schedule, onChange, disabled = false }) {
  const startAtId = useId();
  const set = (patch) => onChange({ ...schedule, ...patch });

  const switchType = (nextType) => {
    if (nextType === schedule.schedule_type) return;
    if (nextType === 'interval') {
      set({
        schedule_type: nextType,
        time_of_day: schedule.time_of_day ? schedule.time_of_day.slice(0, 5) : '00:00',
      });
    } else if (nextType === 'daily' || nextType === 'weekly') {
      set({
        schedule_type: nextType,
        time_of_day: schedule.time_of_day ? schedule.time_of_day.slice(0, 5) : '09:00',
      });
    } else {
      set({ schedule_type: nextType });
    }
  };

  const toggleDay = (value) =>
    set({
      days_of_week: schedule.days_of_week.includes(value)
        ? schedule.days_of_week.filter((d) => d !== value)
        : [...schedule.days_of_week, value],
    });

  const hasPresetInterval = INTERVAL_PRESETS.some((p) => p.value === schedule.interval_minutes);

  function renderScheduleBody() {
    if (schedule.schedule_type === 'manual') {
      return (
        <p className={`text-xs ${TEXT_FAINT}`}>
          Runs only when you click Run now — nothing is scheduled automatically.
        </p>
      );
    }
    if (schedule.schedule_type === 'interval') {
      return (
        <div className="space-y-3">
          <select
            value={schedule.interval_minutes}
            disabled={disabled}
            onChange={(e) => set({ interval_minutes: Number(e.target.value) })}
            className={INPUT_CLASS}
          >
            {!hasPresetInterval && schedule.interval_minutes ? (
              <option value={schedule.interval_minutes}>
                {(() => {
                  const text = formatInterval(schedule.interval_minutes);
                  return text.charAt(0).toUpperCase() + text.slice(1);
                })()}
              </option>
            ) : null}
            {INTERVAL_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <label htmlFor={startAtId} className={`text-xs font-medium ${TEXT_SECONDARY}`}>
              Starting at
            </label>
            <TextInput
              id={startAtId}
              type="time"
              value={schedule.time_of_day ? schedule.time_of_day.slice(0, 5) : ''}
              disabled={disabled}
              onChange={(e) => set({ time_of_day: e.target.value })}
              className="w-auto"
            />
            <span className={`text-xs ${TEXT_FAINT}`}>{schedule.timezone}</span>
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-3">
        {(schedule.schedule_type === 'weekly' || schedule.schedule_type === 'daily') && (
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((d) => (
              <button
                key={d.value}
                type="button"
                disabled={disabled}
                onClick={() => toggleDay(d.value)}
                className={chipOptionClassName(schedule.days_of_week.includes(d.value))}
              >
                {d.label}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <TextInput
            type="time"
            value={schedule.time_of_day}
            disabled={disabled}
            onChange={(e) => set({ time_of_day: e.target.value })}
            className="w-auto"
          />
          <span className={`text-xs ${TEXT_FAINT}`}>{schedule.timezone}</span>
        </div>
      </div>
    );
  }

  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={`mb-1.5 block text-sm font-medium ${TEXT_SECONDARY}`}>Recurrence</legend>
      <div className="flex gap-1.5 mb-3">
        {SCHEDULE_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            disabled={disabled}
            aria-pressed={schedule.schedule_type === tab.value}
            onClick={() => switchType(tab.value)}
            className={`${chipOptionClassName(schedule.schedule_type === tab.value)} px-3 py-1.5 rounded-md`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {renderScheduleBody()}

      <p className={`mt-2 text-xs ${TEXT_FAINT}`}>{describeSchedule(schedule)}</p>
    </fieldset>
  );
}
