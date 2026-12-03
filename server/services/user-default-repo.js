import { BadRequest } from 'feathers/errors';

export async function normalizeUserDefaultRepoPatch(context) {
  if (context.data?.default_repo_id === undefined) return context;
  const raw = context.data.default_repo_id;
  if (raw === null || raw === '') {
    context.data.default_repo_id = null;
    return context;
  }
  const repoId = Number(raw);
  if (!Number.isInteger(repoId) || repoId <= 0) {
    throw new BadRequest('default_repo_id must be a positive integer or null');
  }
  const db = context.app.get('db');
  const userId = context.id;
  const link = await db('user_repos').where({ user_id: userId, repo_id: repoId }).first();
  if (!link) {
    throw new BadRequest('Repository is not linked to your account');
  }
  const repo = await db('repos').where({ id: repoId }).whereNull('deleted_at').first();
  if (!repo) {
    throw new BadRequest('Repository not found');
  }
  context.data.default_repo_id = repoId;
  return context;
}
