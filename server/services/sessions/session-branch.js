export function sanitizeBranchName(requestedName, fallbackBranch) {
  if (!requestedName) return fallbackBranch;
  return (
    requestedName
      .toLowerCase()
      .replace(/[^a-z0-9/_.-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || fallbackBranch
  );
}

export function taskBranchForShortId(branchPrefix, shortId) {
  return `${branchPrefix}task-${shortId}`;
}
