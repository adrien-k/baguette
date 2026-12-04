/**
 * @param {string | null | undefined} status
 * @returns {boolean}
 */
export function isTerminalPrStatus(status) {
  return status === 'merged' || status === 'closed';
}
