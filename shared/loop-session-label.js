/** Title base for a loop (name, else first line of prompt). Empty when loop is missing. */
export function loopBaseTitle(loop) {
  if (!loop) return '';
  const name = loop.name?.trim();
  if (name) return name;
  const firstLine = typeof loop.prompt === 'string' ? loop.prompt.split('\n')[0]?.trim() : '';
  if (firstLine) return firstLine;
  return '';
}

/**
 * Session list label for a run spawned by a loop.
 *
 * @param {{ name?: string|null, single_session?: boolean|number, prompt?: string|null }} loop
 * @param {number} [runNumber] 1-based index among sessions spawned by this loop (multi-session only).
 */
export function formatLoopSessionLabel(loop, runNumber) {
  const base = loopBaseTitle(loop) || 'Loop run';
  if (loop.single_session) return base;
  if (!Number.isInteger(runNumber) || runNumber < 1) return base;
  return `${base} #${runNumber}`;
}
