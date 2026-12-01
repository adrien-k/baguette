/**
 * Session list label for a run spawned by a loop.
 *
 * @param {{ name?: string|null, single_session?: boolean|number }} loop
 * @param {number} [runNumber] 1-based index among sessions spawned by this loop (multi-session only).
 */
export function formatLoopSessionLabel(loop, runNumber) {
  const base = loop.name?.trim() || 'Loop run';
  if (loop.single_session) return base;
  if (!Number.isInteger(runNumber) || runNumber < 1) return base;
  return `${base} #${runNumber}`;
}
