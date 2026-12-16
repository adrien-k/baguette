import { gitAuthFromRepo, isLocalRepo } from '../../../shared/repo-origin.js';

import { getGithubToken } from '../agent-settings.js';

export async function sessionRepoIsLocal(app, session) {
  if (!session?.repo_id) return isLocalRepo(session?.repo_full_name);
  const repo = await app.get('db')('repos').where({ id: session.repo_id }).first();
  return isLocalRepo(repo ?? session.repo_full_name);
}

export async function sessionGitAuth(app, session, user) {
  const repo = session?.repo_id
    ? await app.get('db')('repos').where({ id: session.repo_id }).first()
    : null;
  return gitAuthFromRepo(repo, {
    token: getGithubToken(user),
    userId: user?.id ?? session?.user_id ?? null,
  });
}
