import loadPrompt from '../prompts/loadPrompt.js';
import { isGlobalSession } from '../../shared/session-scope.js';
import { combinePromptExtensions } from '../../shared/agent-prompts.js';
import { repoAccessMode } from '../../shared/repo-origin.js';
import { loadBaguetteAgentPrompt } from './baguette-config.js';
import { sessionMcpPromptServers } from './user-mcp-runtime.js';
import { buildPreloadedSkillsPrompt, parseAutoLoadSkillLabels } from './skill-resolution.js';
import { buildGlobalIntegrationPrompt } from './integration-prompt.js';

const PR_METADATA_HINT_GITHUB =
  'Use **`UpdateSession`** to change label and description; for pull request title, URL, and description on GitHub, call **`GetGithubPr`**.';

const PR_METADATA_HINT_NO_API =
  'Use **`UpdateSession`** to change label and description. **`CurrentSessionInfo`** and **`UpdateSession`** are the source of title and description for this session.';

const SUBAGENT_SESSION_TOOLS_GITHUB =
  '**`CurrentSessionInfo`**, **`GetGithubPr`**, **`GitPull`**, **`GitFetch`**';

const SUBAGENT_SESSION_TOOLS_LOCAL = '**`CurrentSessionInfo`**';

const GLOBAL_REPOS_ACCESS_NOTE_DEFAULT =
  'Other top-level entries under `repos_path` are other linked repos. You may list and read them; do not change, delete, or wipe them.';

const GLOBAL_REPOS_ACCESS_NOTE_RESTRICTED =
  'Only the repositories allowed by this integration are present in `repos_path`. Do not read, list, or access any files outside `repos_path`.';

/** @param {{ agent_type?: string | null }} [agent] */
function buildPromptRole(agent) {
  if (agent?.agent_type === 'subagent') return 'subagent';
  return 'builder';
}

/**
 * Snippet names / one-liners for this session's git remote.
 * Defaults to github (Settings preview and callers that omit repo).
 */
function promptSnippetsForAccess(accessMode = 'github') {
  if (accessMode === 'local') {
    return {
      gitRemote: 'git-remote-local',
      endOfTurn: 'builder-end-of-turn-local',
      prMetadataHint: PR_METADATA_HINT_NO_API,
      subagentSessionTools: SUBAGENT_SESSION_TOOLS_LOCAL,
    };
  }
  return {
    gitRemote: 'git-remote-github',
    endOfTurn: 'builder-end-of-turn-prompt',
    prMetadataHint: PR_METADATA_HINT_GITHUB,
    subagentSessionTools: SUBAGENT_SESSION_TOOLS_GITHUB,
  };
}

async function resolveRepoRow(sessionRow, { repo = null, db = null } = {}) {
  if (repo) return repo;
  if (!sessionRow?.repo_id || !db) return null;
  return db('repos').where({ id: sessionRow.repo_id }).first();
}

function accessModeFromRepo(repo) {
  if (!repo) return 'github';
  return repoAccessMode(repo);
}

/**
 * Builds the full system prompt append string for a builder session.
 * Returns the rendered build-prompt.md template with all variables substituted.
 */
async function renderBasePromptForSession(sessionPath, role, { prMetadataHint } = {}) {
  const base = await loadPrompt('base-prompt', {
    session_pr_metadata_hint: prMetadataHint ?? PR_METADATA_HINT_GITHUB,
  });
  const roleExtension = sessionPath ? await loadBaguetteAgentPrompt(sessionPath, role) : null;
  const combined = combinePromptExtensions(roleExtension ?? '');
  const extra = combined ? `\n\n## Additional instructions\n\n${combined}\n` : '';
  return base + extra;
}

async function loadSubagentWorktreeSection(agent) {
  const promptName = agent?.worktree_path
    ? 'subagent-role-isolated-worktree'
    : 'subagent-role-shared-worktree';
  return loadPrompt(promptName, {});
}

async function loadRoleAndEndOfTurn(role, snippets, { agent = null } = {}) {
  const gitRemotePrompt = await loadPrompt(snippets.gitRemote, {});
  const rolePromptName = role === 'subagent' ? 'subagent-role-prompt' : 'builder-role-prompt';
  const subagentWorktreeSection =
    role === 'subagent' ? await loadSubagentWorktreeSection(agent) : '';
  const builderRolePrompt = await loadPrompt(rolePromptName, {
    git_remote_prompt: gitRemotePrompt,
    subagent_session_tools: snippets.subagentSessionTools,
    subagent_worktree_section: subagentWorktreeSection,
  });
  const repoConfigPrompt =
    role === 'builder' ? await loadPrompt('build-prompt-repo-config-prompt', {}) : '';
  const builderEndOfTurnPrompt = role === 'builder' ? await loadPrompt(snippets.endOfTurn, {}) : '';
  const runningCommandsPrompt = await loadPrompt('running-commands-prompt', {});
  return { builderRolePrompt, repoConfigPrompt, builderEndOfTurnPrompt, runningCommandsPrompt };
}

/**
 * "When and why" guidance for the MCP servers this session's snapshot enables.
 * Repository key: no SDK surfaces a model-visible per-server description, so
 * the user's Settings → Integrations text rides on the session prompt. Rendered
 * only when at least one enabled server actually has a description, and SSE
 * entries are dropped for Pi turns because Pi never attaches them.
 */
async function userMcpSection(sessionRow, { db = null, agentSdk = null } = {}) {
  if (!db) return '';
  const servers = await sessionMcpPromptServers(db, sessionRow);
  const described = servers
    .filter((row) => row.description?.trim())
    .filter((row) => agentSdk !== 'pi' || row.transport !== 'sse');
  if (!described.length) return '';
  const lines = described.map((row) => `- \`${row.name}\`: ${row.description.trim()}`);
  return [
    '## User MCP servers',
    '',
    `These MCP servers are attached to this session's agents (tool names like \`mcp__${described[0].name}__<tool>\`). The user wrote this guidance in Settings → Integrations about when and why to use them:`,
    '',
    ...lines,
    '',
    'If you need another server this user already configured, call **`RequestMcpServer`** with its name. When the result is `approval_requested`, end your turn; it attaches on the next turn after the user approves. Do not fail the turn because a configured server is missing from this list.',
  ].join('\n');
}

export async function buildSystemPromptAppend(
  sessionRow,
  { agent = null, repo = null, db = null, agentSdk = null, app = null } = {}
) {
  const mcpSection = await userMcpSection(sessionRow, { db, agentSdk });

  async function finishPrompt(basePrompt) {
    let out = basePrompt;
    const autoLabels = parseAutoLoadSkillLabels(sessionRow?.auto_load_skills);
    if (autoLabels.length && app) {
      const skillsSection = await buildPreloadedSkillsPrompt(app, sessionRow, autoLabels);
      if (skillsSection) out = `${out}\n\n${skillsSection}`;
    }
    return mcpSection ? `${out}\n\n${mcpSection}` : out;
  }

  if (isGlobalSession(sessionRow)) {
    const { hasRestrictedRepos, section } = await buildGlobalIntegrationPrompt(db, sessionRow);
    const reposAccessNote = hasRestrictedRepos
      ? GLOBAL_REPOS_ACCESS_NOTE_RESTRICTED
      : GLOBAL_REPOS_ACCESS_NOTE_DEFAULT;
    let prompt = await loadPrompt('global-prompt', {
      repos_access_note: reposAccessNote,
    });
    if (section) {
      prompt = `${prompt}\n\n${section}`;
    }
    return finishPrompt(prompt);
  }

  const repoRow = await resolveRepoRow(sessionRow, { repo, db });
  const snippets = promptSnippetsForAccess(accessModeFromRepo(repoRow));

  const sessionPath = sessionRow?.session_path ?? null;
  const role = buildPromptRole(agent);
  const { builderRolePrompt, repoConfigPrompt, builderEndOfTurnPrompt, runningCommandsPrompt } =
    await loadRoleAndEndOfTurn(role, snippets, { agent });
  const buildTemplate = role === 'subagent' ? 'subagent-build-prompt' : 'build-prompt';
  const templateVars = {
    base_prompt: await renderBasePromptForSession(sessionPath, role, {
      prMetadataHint: snippets.prMetadataHint,
    }),
    builder_role_prompt: builderRolePrompt,
    subagent_session_tools: snippets.subagentSessionTools,
    running_commands_prompt: runningCommandsPrompt,
  };
  if (buildTemplate === 'build-prompt') {
    templateVars.repo_config_prompt = repoConfigPrompt;
    templateVars.builder_end_of_turn_prompt = builderEndOfTurnPrompt;
  }
  const prompt = await loadPrompt(buildTemplate, templateVars);
  return finishPrompt(prompt);
}

/** Uninterpolated base-prompt.md for Settings (readonly base) — github/default text. */
async function loadBaseSessionPromptTemplate() {
  return loadPrompt('base-prompt', { session_pr_metadata_hint: PR_METADATA_HINT_GITHUB });
}

/** Full build-prompt.md for Settings (builder; no repo extension). */
export async function loadFullSessionPromptTemplate() {
  const snippets = promptSnippetsForAccess('github');
  const basePrompt = await loadBaseSessionPromptTemplate();
  const { builderRolePrompt, repoConfigPrompt, builderEndOfTurnPrompt, runningCommandsPrompt } =
    await loadRoleAndEndOfTurn('builder', snippets);
  return loadPrompt('build-prompt', {
    base_prompt: basePrompt,
    builder_role_prompt: builderRolePrompt,
    repo_config_prompt: repoConfigPrompt,
    builder_end_of_turn_prompt: builderEndOfTurnPrompt,
    running_commands_prompt: runningCommandsPrompt,
  });
}

/** Full build-prompt.md for Settings (subagent; no repo extension). */
export async function loadFullSubagentPromptTemplate() {
  const snippets = promptSnippetsForAccess('github');
  const basePrompt = await loadBaseSessionPromptTemplate();
  const sharedWorktreeSection = await loadPrompt('subagent-role-shared-worktree', {});
  const builderRolePrompt = await loadPrompt('subagent-role-prompt', {
    git_remote_prompt: await loadPrompt(snippets.gitRemote, {}),
    subagent_session_tools: snippets.subagentSessionTools,
    subagent_worktree_section: sharedWorktreeSection,
  });
  return loadPrompt('subagent-build-prompt', {
    base_prompt: basePrompt,
    builder_role_prompt: builderRolePrompt,
    subagent_session_tools: snippets.subagentSessionTools,
    running_commands_prompt: await loadPrompt('running-commands-prompt', {}),
  });
}

/**
 * System prompt append for a one-off review turn (not a session agent).
 */
export async function buildReviewSystemPromptAppend(
  sessionRow,
  userReviewPrompt = '',
  { repo = null, db = null, agentSdk = null } = {}
) {
  const sessionPath = sessionRow?.session_path ?? null;
  const repoRow = await resolveRepoRow(sessionRow, { repo, db });
  const snippets = promptSnippetsForAccess(accessModeFromRepo(repoRow));
  const repoReview = sessionPath ? await loadBaguetteAgentPrompt(sessionPath, 'reviewer') : null;
  const combined = combinePromptExtensions(repoReview ?? '', userReviewPrompt?.trim() ?? '');
  const extra = combined ? `## Additional review instructions\n\n${combined}\n` : '';
  const prompt = await loadPrompt('review-prompt', {
    user_review_prompt: extra,
    base_prompt: await loadPrompt('base-prompt', {
      session_pr_metadata_hint: snippets.prMetadataHint,
    }),
  });
  const mcpSection = await userMcpSection(sessionRow, { db, agentSdk });
  return mcpSection ? `${prompt}\n\n${mcpSection}` : prompt;
}

/** Full review-prompt.md for Settings with base-prompt.md embedded (no user extension). */
export async function loadFullReviewPromptTemplate() {
  const basePrompt = await loadPrompt('base-prompt', {
    session_pr_metadata_hint: PR_METADATA_HINT_GITHUB,
  });
  return loadPrompt('review-prompt', {
    user_review_prompt: '',
    base_prompt: basePrompt,
  });
}
