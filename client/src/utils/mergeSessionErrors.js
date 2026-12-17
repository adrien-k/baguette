/** Merge succeeded on GitHub but session archive failed (server BadRequest). */
export function isMergeSucceededArchiveFailed(err) {
  const msg = err?.message ?? '';
  return msg.includes('PR merged successfully') && /archiv/i.test(msg);
}

export function mergeFailureToastLabel(err, { localMerge = false } = {}) {
  if (isMergeSucceededArchiveFailed(err)) {
    return localMerge ? 'Merged, but archiving failed' : 'PR merged, but archiving failed';
  }
  return localMerge ? 'Failed to merge' : 'Failed to merge PR';
}

function mergeFailureErrorText(error) {
  if (typeof error === 'string') return error.trim();
  if (error?.message && typeof error.message === 'string') return error.message.trim();
  return '';
}

/**
 * User message posted when merge fails and the user asks the agent to fix it.
 * Includes the merge error and what was being merged — not git-sync instructions.
 */
export function buildMergeFailureFixMessage({
  error,
  localMerge = false,
  prNumber,
  baseBranch,
} = {}) {
  const errorText = mergeFailureErrorText(error);
  const target = baseBranch ? ` into ${baseBranch}` : '';
  let what;
  if (localMerge) {
    what = `Merging this session branch${target} locally failed.`;
  } else if (prNumber) {
    what = `Merging pull request #${prNumber}${target} failed.`;
  } else {
    what = `Merging the pull request${target} failed.`;
  }

  const lines = [what, 'Please fix the problem and retry the merge.'];
  if (errorText) {
    lines.push('', 'Error:', errorText);
  }
  return lines.join('\n');
}
