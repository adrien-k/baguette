import { resolveDataDirRelativePath } from '../../../config.js';
import { isGlobalSession } from '../../../../shared/session-scope.js';
import { githubApiAvailable, repoAccessMode } from '../../../../shared/repo-origin.js';
import { parseAgentFixedPushBranches } from '../../../../shared/agent-fixed-push-branches.js';
import { ok } from './result.js';

const BUILDER_SESSION_RESTRICTIONS =
  "Work exclusively within this session's session_path (the git worktree root returned above). Do not read, edit, search files, or run any shell command outside of it. If session_path is not already your shell cwd, cd into it or pass it as the shell tool's working_directory before git or other repo-local commands.";

const ISOLATED_SUBAGENT_RESTRICTIONS =
  "Work exclusively within subagent_worktree_path (your isolated git worktree root returned above). Do not read, edit, search files, or run shell commands in the parent session worktree (session_path) or outside your subagent worktree. If subagent_worktree_path is not already your shell cwd, cd into it or pass it as the shell tool's working_directory before git or other repo-local commands.";

const REVIEW_READ_ONLY_SESSION_RESTRICTIONS =
  "Work exclusively within this session's session_path (the git worktree root returned above). You may read files and run read-only git/search commands there only. Do not edit files or run commands that change the working tree. If session_path is not already your shell cwd, cd into it or pass it as the shell tool's working_directory before repo-local commands.";

const GLOBAL_REPOS_RESTRICTIONS =
  'Work exclusively within repos_path (the shared repositories folder returned above). You have read-only file access and web fetch — do not edit, write, or delete files, and do not run shell commands. Only read files to answer simple questions; do not do long code analysis to plan out a code change (delegate that to a per-repo session).';

const DESCRIPTION_PREFIX =
  'Get the current session label, pr_description, session_path (repo root for repo sessions), base_branch, remote_branch, local_branch, working_directory_restrictions, and (for repo sessions) repo_access_mode, git_remote, github_api_available, and agent_fixed_push_branches (shared integration branches where GitPush skips user approval for normal pushes). Session plans live in the database — use ListPlans / CreatePlan / StartPlan / EditPlan / CompletePlan. ';

const DESCRIPTION_SUFFIX =
  ' `git_commits_to_push` is commits on HEAD not yet on origin/<remote_branch> (what a push of this session branch would add). `git_commits_not_on_any_remote` is commits on HEAD not on any remote-tracking ref (archive warning; stacked-parent commits already on another remote do not count).';

const DESCRIPTION_PR_READ =
  'Use **`UpdateSession`** to change label, description, and/or base_branch; use **`GetGithubPr`** when you need the live GitHub PR URL or synced title/body.';

const DESCRIPTION_NO_PR_READ =
  'Use **`UpdateSession`** to change label, description, and/or base_branch — that is the source of title and description for this session.';

export function currentSessionInfoDescription({ githubApiAvailable: apiAvailable = true } = {}) {
  const mid = apiAvailable ? DESCRIPTION_PR_READ : DESCRIPTION_NO_PR_READ;
  return DESCRIPTION_PREFIX + mid + DESCRIPTION_SUFFIX;
}

function isolatedSubagentFromCaller(callerAgent) {
  if (!callerAgent?.worktree_path) return null;
  const subagentWorktreePath = resolveDataDirRelativePath(callerAgent.worktree_path) || '';
  if (!subagentWorktreePath) return null;
  return {
    subagent_worktree_path: subagentWorktreePath,
    subagent_local_branch: callerAgent.local_branch ?? null,
  };
}

/**
 * @param {object} sessionRow
 * @param {{ readOnlySession?: boolean, repo?: object | null, token?: string | null, callerAgent?: object | null, integration?: object | null }} [options]
 */
function buildCurrentSessionInfo(
  sessionRow,
  {
    readOnlySession = false,
    repo = null,
    token = null,
    callerAgent = null,
    integration = null,
  } = {}
) {
  const sessionPath =
    sessionRow.absolute_session_path || resolveDataDirRelativePath(sessionRow.session_path) || '';

  if (isGlobalSession(sessionRow)) {
    const effectiveIntegration = sessionRow.integration_id != null ? integration : null;
    const info = {
      is_global: true,
      session_id: sessionRow.id,
      label: sessionRow.label ?? null,
      ...(sessionPath ? { repos_path: sessionPath } : {}),
      working_directory_restrictions: GLOBAL_REPOS_RESTRICTIONS,
    };
    if (effectiveIntegration) {
      info.integration = {
        id: effectiveIntegration.id,
        type: effectiveIntegration.type,
        name: effectiveIntegration.name,
        chat_id: effectiveIntegration.chat_id ?? null,
        message_thread_id: effectiveIntegration.message_thread_id ?? null,
        allowed_repos: effectiveIntegration.allowed_repos ?? null,
      };
    }
    return info;
  }

  const baseBranch = sessionRow.base_branch || 'main';
  const remoteBranch = sessionRow.remote_branch || null;
  const localBranch = sessionRow.local_branch || null;
  const pushRef = remoteBranch || localBranch;
  const origin = repo?.origin ?? null;

  const isolatedSubagent = isolatedSubagentFromCaller(callerAgent);
  let workingDirectoryRestrictions = readOnlySession
    ? REVIEW_READ_ONLY_SESSION_RESTRICTIONS
    : BUILDER_SESSION_RESTRICTIONS;
  if (isolatedSubagent && !readOnlySession) {
    workingDirectoryRestrictions = ISOLATED_SUBAGENT_RESTRICTIONS;
  }

  const info = {
    is_global: false,
    session_id: sessionRow.id,
    label: sessionRow.label ?? null,
    pr_description: sessionRow.pr_description ?? null,
    repo_full_name: sessionRow.repo_full_name ?? null,
    base_branch: baseBranch,
    remote_branch: remoteBranch,
    local_branch: localBranch,
    session_path: sessionPath,
    working_directory_restrictions: workingDirectoryRestrictions,
    git_diff_against_base: `git diff origin/${baseBranch}...HEAD`,
    git_merge_base_with_base: `git merge-base HEAD origin/${baseBranch}`,
    git_commits_not_on_any_remote: 'git rev-list --count HEAD --not --remotes',
    repo_access_mode: repo ? repoAccessMode(repo) : 'github',
    git_remote: origin,
    github_api_available: githubApiAvailable({ token, origin }),
    agent_fixed_push_branches: parseAgentFixedPushBranches(repo),
  };
  if (pushRef) {
    info.git_commits_to_push = `git rev-list --count origin/${pushRef}..HEAD`;
    info.git_commits_behind_remote = `git rev-list --count HEAD..origin/${pushRef}`;
  }
  if (isolatedSubagent) {
    info.subagent_worktree_path = isolatedSubagent.subagent_worktree_path;
    info.subagent_local_branch = isolatedSubagent.subagent_local_branch;
  }
  return info;
}

export function createCurrentSessionInfoTool(getSessionRow, options = {}) {
  const {
    readOnlySession = false,
    getRepo = null,
    getToken = null,
    getCallerAgent = null,
    getIntegration = null,
  } = options;
  const apiAvailable = options.githubApiAvailable ?? true;
  return {
    name: 'CurrentSessionInfo',
    description: currentSessionInfoDescription({ githubApiAvailable: apiAvailable }),
    schema: {},
    handler: async () => {
      const session = await getSessionRow();
      let repo = null;
      let token = null;
      let callerAgent = null;
      let integration = null;
      if (getRepo) {
        try {
          repo = await getRepo();
        } catch {
          repo = null;
        }
      }
      if (getToken) {
        try {
          token = await getToken();
        } catch {
          token = null;
        }
      }
      if (getCallerAgent) {
        try {
          callerAgent = await getCallerAgent();
        } catch {
          callerAgent = null;
        }
      }
      if (getIntegration && session?.integration_id != null) {
        try {
          integration = await getIntegration(session);
        } catch {
          integration = null;
        }
      }
      return ok(
        buildCurrentSessionInfo(session, {
          readOnlySession,
          repo,
          token,
          callerAgent,
          integration,
        })
      );
    },
  };
}
