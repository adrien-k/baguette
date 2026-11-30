import { useState, useEffect, useMemo } from 'react';

/** Match a sidebar/list row to the current route id. */
export function findByRouteId(list, routeId) {
  if (routeId == null || routeId === '') return undefined;
  return list?.find((item) => String(item.id) === String(routeId));
}

function updatedAtMs(row) {
  const value = row?.updated_at;
  if (value == null || value === '') return 0;
  // SQLite CURRENT_TIMESTAMP is UTC without a zone marker; Date.parse would read it as local.
  const isZoneless =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value);
  const ms = Date.parse(isZoneless ? `${value.replace(' ', 'T')}Z` : value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Prefer the later `updated_at` between a loops.get row and the sidebar list row.
 * Ties keep `fetched` so a stale list cannot overlay a just-saved get.
 */
export function preferFresherLoop(fetched, listRow) {
  if (!fetched) return listRow ?? null;
  if (!listRow) return fetched;
  if (String(fetched.id) !== String(listRow.id)) return fetched;
  if (updatedAtMs(listRow) > updatedAtMs(fetched)) return listRow;
  return fetched;
}

/**
 * Prefer the fetched record when it matches the route; otherwise the list row.
 * Synchronous so workspace headers can render the current name on the first paint.
 */
export function resolveWorkspaceEntity({ routeId, isNewRoute, fetched, list }) {
  if (isNewRoute || routeId == null || routeId === '') return null;
  const fromList = findByRouteId(list, routeId);
  if (fetched && String(fetched.id) === String(routeId)) {
    return fromList ? { ...fetched, ...fromList } : fetched;
  }
  return fromList ?? null;
}

/**
 * Shared session/loop header loading: list hydration + last-known snapshot.
 * Show chrome when `isNewRoute || entity`. Use `headerEntity` for the title row
 * (falls back to snapshot only while `entity` is briefly null on the same route).
 */
export function useWorkspaceHeaderEntity({ routeId, isNewRoute, fetched, list }) {
  const entity = useMemo(
    () => resolveWorkspaceEntity({ routeId, isNewRoute, fetched, list }),
    [routeId, isNewRoute, fetched, list]
  );

  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (isNewRoute) {
      setSnapshot(null);
      return;
    }
    if (entity) setSnapshot(entity);
  }, [entity, isNewRoute]);

  return {
    entity,
    headerEntity: entity ?? snapshot,
    awaiting: !isNewRoute && Boolean(routeId) && !entity,
  };
}
