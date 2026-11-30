import { describe, expect, it } from 'vitest';
import {
  findByRouteId,
  preferFresherLoop,
  resolveWorkspaceEntity,
} from '../useWorkspaceHeaderEntity.js';

describe('findByRouteId', () => {
  const list = [
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
  ];

  it('matches string and number ids', () => {
    expect(findByRouteId(list, '2')?.name).toBe('B');
    expect(findByRouteId(list, 1)?.name).toBe('A');
  });

  it('returns undefined when missing', () => {
    expect(findByRouteId(list, 9)).toBeUndefined();
    expect(findByRouteId(list, null)).toBeUndefined();
    expect(findByRouteId(undefined, 1)).toBeUndefined();
  });
});

describe('resolveWorkspaceEntity', () => {
  const list = [{ id: 1, name: 'from-list' }];
  const fetched = { id: 1, name: 'from-fetch' };

  it('returns null on the create route', () => {
    expect(
      resolveWorkspaceEntity({
        routeId: 1,
        isNewRoute: true,
        fetched,
        list,
      })
    ).toBeNull();
  });

  it('merges the list row onto the fetched record when both match the route', () => {
    expect(
      resolveWorkspaceEntity({
        routeId: '1',
        isNewRoute: false,
        fetched: { ...fetched, enabled: true },
        list: [{ id: 1, name: 'from-list', enabled: false }],
      })
    ).toMatchObject({ name: 'from-list', enabled: false });
  });

  it('falls back to the list row while fetch is in flight or for another id', () => {
    expect(
      resolveWorkspaceEntity({
        routeId: 1,
        isNewRoute: false,
        fetched: null,
        list,
      })?.name
    ).toBe('from-list');
    expect(
      resolveWorkspaceEntity({
        routeId: 1,
        isNewRoute: false,
        fetched: { id: 99, name: 'stale' },
        list,
      })?.name
    ).toBe('from-list');
  });

  it('returns null when neither fetch nor list has the route', () => {
    expect(
      resolveWorkspaceEntity({
        routeId: 3,
        isNewRoute: false,
        fetched: null,
        list,
      })
    ).toBeNull();
  });
});

describe('preferFresherLoop', () => {
  const fetched = {
    id: 1,
    schedule_type: 'daily',
    updated_at: '2026-01-01T12:00:00.000Z',
  };
  const listRow = {
    id: 1,
    schedule_type: 'manual',
    updated_at: '2026-01-01T12:00:01.000Z',
  };

  it('returns the list row when it is newer', () => {
    expect(preferFresherLoop(fetched, listRow).schedule_type).toBe('manual');
  });

  it('keeps fetched when timestamps tie', () => {
    expect(
      preferFresherLoop(fetched, { ...listRow, updated_at: fetched.updated_at }).schedule_type
    ).toBe('daily');
  });

  it('keeps fetched when it is newer', () => {
    expect(
      preferFresherLoop(fetched, { ...listRow, updated_at: '2026-01-01T11:00:00.000Z' })
        .schedule_type
    ).toBe('daily');
  });

  it('treats a zoneless SQLite list timestamp as UTC so a later ISO get wins', () => {
    expect(
      preferFresherLoop(
        { ...fetched, updated_at: '2026-11-30T20:30:05.000Z' },
        { ...listRow, updated_at: '2026-11-30 20:30:00' }
      ).schedule_type
    ).toBe('daily');
  });

  it('falls back to whichever row exists', () => {
    expect(preferFresherLoop(null, listRow)).toBe(listRow);
    expect(preferFresherLoop(fetched, null)).toBe(fetched);
    expect(preferFresherLoop(null, null)).toBeNull();
  });
});
