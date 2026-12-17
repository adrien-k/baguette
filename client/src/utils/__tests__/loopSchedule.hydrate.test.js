import { describe, expect, it } from 'vitest';
import { loopScheduleHydrationKey, shouldHydrateLoopScheduleFields } from '../loopSchedule.js';

describe('shouldHydrateLoopScheduleFields', () => {
  it('hydrates when the server record id or updated_at changes', () => {
    expect(
      shouldHydrateLoopScheduleFields({
        recordKey: '1:t2',
        lastHydratedKey: '1:t1',
        dirty: false,
      })
    ).toBe(true);
  });

  it('skips when this record was already applied', () => {
    expect(
      shouldHydrateLoopScheduleFields({
        recordKey: '1:t1',
        lastHydratedKey: '1:t1',
        dirty: false,
      })
    ).toBe(false);
  });

  it('skips when the user already changed schedule or create-new-branch', () => {
    expect(
      shouldHydrateLoopScheduleFields({
        recordKey: '1:t2',
        lastHydratedKey: '1:t1',
        dirty: true,
      })
    ).toBe(false);
    expect(
      shouldHydrateLoopScheduleFields({
        recordKey: '1:t1',
        lastHydratedKey: null,
        dirty: true,
      })
    ).toBe(false);
  });
});

describe('loopScheduleHydrationKey', () => {
  it('joins id, updated_at, and schedule fields so a stub row can hydrate later', () => {
    expect(loopScheduleHydrationKey({ id: 9, updated_at: '2026-01-01T00:00:00.000Z' })).toBe(
      '9:2026-01-01T00:00:00.000Z::::null::0'
    );
    expect(
      loopScheduleHydrationKey({
        id: 9,
        updated_at: '2026-01-01T00:00:00.000Z',
        schedule_type: 'daily',
        time_of_day: '09:00',
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        timezone: 'UTC',
        create_new_branch: true,
      })
    ).toBe('9:2026-01-01T00:00:00.000Z:daily::09:00:[0,1,2,3,4,5,6]:UTC:1');
    expect(loopScheduleHydrationKey(null)).toBe('');
  });
});
