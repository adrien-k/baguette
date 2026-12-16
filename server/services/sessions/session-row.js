/** Internal identifier — derived names (branch, worktree, docker) only, never sent to clients. */
export function withoutShortId(session) {
  if (!session || session.short_id == null) return session;
  const { short_id: _shortId, ...rest } = session;
  return rest;
}
