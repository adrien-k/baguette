import { sessionGitAuth, sessionRepoIsLocal } from './session-repo.js';

import { NotFound, BadRequest } from 'feathers/errors';

import { loadBaguetteConfig } from '../baguette-config.js';
import {
  gitDiff,
  gitShowCommitDiff,
  gitDiffNumstat,
  gitShowCommitNumstat,
  gitLocalAndRemoteSha,
  gitLogSinceBase,
  gitFetch,
  gitCommitsToPush,
  gitPush,
  gitPull,
  gitMergeSessionIntoBase,
  mergePR,
  markPRReady,
  markPRDraft,
  upsertPR,
  getOpenPRByNumber,
  getPRStatus,
  splitPrBody,
  buildPrBody,
  buildSessionFooter,
  withDescriptionLink,
} from '../github.js';

import { persistGitPushApprovalOutcome } from '../git-push-approval-persistence.js';

import * as sessionPushWorktree from '../session-push-worktree.js';
import { loadSessionFooterUsageLines } from '../pr-footer-usage.js';
import logger from '../../logger.js';

import { resolveRepoPath, resolveDataDirRelativePath } from '../../config.js';

import { isGlobalSession } from '../../../shared/session-scope.js';
import { isTerminalPrStatus } from '../../../shared/pr-status.js';

import {
  findSessionImagePlaceholders,
  hasSessionImagePlaceholders,
  interpolateSessionImagePlaceholders,
} from '../../../shared/session-images.js';
import { groomSessionImages } from '../feathers/session-images.service.js';

import { computeSessionGitStatus, sessionNeedsPrMetadataSync } from '../session-git-status.js';

import { getSessionPreviewUrl } from '../preview-services.js';

import { getGithubToken } from '../agent-settings.js';
import { storedPrStatusSkipsGithubRefresh } from '../session-pr-status.js';

import { resolveSessionDiffResponse } from '../session-diff.js';

export async function diff(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) return { diff: '' };
  const cwd = resolveDataDirRelativePath(session.session_path);
  try {
    const user = await service.app.service('users').get(session.user_id, {});
    const auth = await sessionGitAuth(service.app, session, user);
    const currentBranch = session.remote_branch || session.local_branch;
    await Promise.all([
      session.base_branch ? gitFetch(cwd, auth, session.base_branch).catch(() => {}) : null,
      currentBranch && currentBranch !== session.base_branch
        ? gitFetch(cwd, auth, currentBranch).catch(() => {})
        : null,
    ]);
    const commitSha =
      data && typeof data === 'object' && data.commit && data.commit !== 'all'
        ? String(data.commit)
        : null;
    const requestedFile =
      data && typeof data === 'object' && data.file_path ? String(data.file_path).trim() : null;
    const knownFileByFile = data && typeof data === 'object' && data.file_by_file === true;
    const getFullDiff = (opts) =>
      commitSha ? gitShowCommitDiff(cwd, commitSha, opts) : gitDiff(cwd, session.base_branch, opts);
    const getFileList = () =>
      commitSha ? gitShowCommitNumstat(cwd, commitSha) : gitDiffNumstat(cwd, session.base_branch);
    const getFileDiff = (filePath) =>
      commitSha
        ? gitShowCommitDiff(cwd, commitSha, { filePath })
        : gitDiff(cwd, session.base_branch, { filePath });
    const { diff, file_by_file, file_path } = await resolveSessionDiffResponse({
      getFullDiff,
      getFileList,
      getFileDiff,
      requestedFile,
      knownFileByFile,
    });
    return {
      diff,
      file_by_file,
      file_path,
      commit_sha: commitSha,
    };
  } catch (err) {
    return { diff: '', error: err.message };
  }
}

export async function changedFiles(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) {
    return { files: [], commit: null };
  }
  const cwd = resolveDataDirRelativePath(session.session_path);
  const commitSha =
    data && typeof data === 'object' && data.commit && data.commit !== 'all'
      ? String(data.commit)
      : null;
  try {
    if (!commitSha && session.base_branch) {
      const user = await service.app.service('users').get(session.user_id, {});
      const auth = await sessionGitAuth(service.app, session, user);
      await gitFetch(cwd, auth, session.base_branch).catch(() => {});
    }
    const files = commitSha
      ? await gitShowCommitNumstat(cwd, commitSha)
      : await gitDiffNumstat(cwd, session.base_branch);
    return { files, commit: commitSha };
  } catch (err) {
    return { files: [], commit: commitSha, error: err.message };
  }
}

export async function sessionGitStatus(service, _data, params) {
  const session = params.resolvedSession;
  return computeSessionGitStatus(session);
}

export async function branchCommits(service, _data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) {
    return { commits: [] };
  }
  const cwd = resolveDataDirRelativePath(session.session_path);
  try {
    const user = await service.app.service('users').get(session.user_id, {});
    const auth = await sessionGitAuth(service.app, session, user);
    const currentBranch = session.remote_branch || session.local_branch;
    await Promise.all([
      session.base_branch ? gitFetch(cwd, auth, session.base_branch).catch(() => {}) : null,
      currentBranch && currentBranch !== session.base_branch
        ? gitFetch(cwd, auth, currentBranch).catch(() => {})
        : null,
    ]);
    const commits = await gitLogSinceBase(cwd, session.base_branch);
    return { commits };
  } catch (err) {
    return { commits: [], error: err.message };
  }
}

export async function shas(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path || isGlobalSession(session)) {
    return { local_sha: null, remote_sha: null };
  }
  const cwd = resolveDataDirRelativePath(session.session_path);
  try {
    const user = await service.app.service('users').get(session.user_id, {});
    const auth = await sessionGitAuth(service.app, session, user);
    const branch = data.branch || session.remote_branch || session.local_branch;
    const sourceBranch =
      typeof data?.source_branch === 'string' && data.source_branch.trim()
        ? data.source_branch.trim()
        : null;
    if (branch) await gitFetch(cwd, auth, branch).catch(() => {});
    const shasResult = await gitLocalAndRemoteSha(cwd, branch || null, sourceBranch);
    return { local_sha: shasResult.localSha, remote_sha: shasResult.remoteSha };
  } catch (err) {
    return { local_sha: null, remote_sha: null, error: err.message };
  }
}

export async function merge(service, data, params) {
  const session = params.resolvedSession;
  const user = await service.app.service('users').get(session.user_id, {});
  const db = service.app.get('db');
  const repo = session?.repo_id ? await db('repos').where({ id: session.repo_id }).first() : null;
  if (await sessionRepoIsLocal(service.app, session)) {
    if (!session?.session_path) throw new BadRequest('Session has no worktree');
    if (!session.base_branch) throw new BadRequest('No base branch configured');
    const sourceBranch = session.local_branch || session.remote_branch;
    if (!sourceBranch) throw new BadRequest('No session branch to merge');
    const mainRepoPath = resolveRepoPath(repo);
    if (!mainRepoPath) throw new BadRequest('Repository path not found');
    const cwd = resolveDataDirRelativePath(session.session_path);
    try {
      await gitMergeSessionIntoBase({
        worktreePath: cwd,
        mainRepoPath,
        baseBranch: session.base_branch,
        sourceBranch,
      });
    } catch (err) {
      if (err?.conflict) throw new BadRequest(err.message);
      throw err;
    }
    await service.app
      .service('sessions')
      .patch(
        session.id,
        { pr_status: 'merged' },
        { provider: undefined, user: { id: session.user_id } }
      );
    if (data?.archive) {
      void service.archive(session.id, params).catch((archiveErr) => {
        logger.warn(
          { sessionId: session.id, err: archiveErr?.message },
          'Archive after merge failed'
        );
      });
    }
    return { ok: true, merged: true, archived: !!data?.archive, local: true };
  }

  if (!session?.pr_number) throw new BadRequest('No PR to merge');
  const token = getGithubToken(user);
  if (!token) throw new BadRequest('No GitHub token configured');
  if (session.pr_status === 'draft') {
    await markPRReady(token, session.repo_full_name, session.pr_number);
  }
  await mergePR(token, session.repo_full_name, session.pr_number);
  await service.app
    .service('sessions')
    .patch(
      session.id,
      { pr_status: 'merged' },
      { provider: undefined, user: { id: session.user_id } }
    );
  if (data?.archive) {
    void service.archive(session.id, params).catch((err) => {
      logger.warn({ sessionId: session.id, err: err?.message }, 'Archive after merge failed');
    });
  }
  return { ok: true, merged: true, archived: !!data?.archive };
}

export async function setPrDraft(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.pr_number) throw new BadRequest('No pull request');
  const draft = data?.draft;
  if (typeof draft !== 'boolean') throw new BadRequest('draft must be a boolean');
  const status = session.pr_status ?? 'open';
  if (status === 'merged' || status === 'closed') {
    throw new BadRequest('Cannot change draft status for a closed pull request');
  }
  const user = await service.app.service('users').get(session.user_id, {});
  const token = getGithubToken(user);
  if (!token) throw new BadRequest('No GitHub token configured');
  if (draft) {
    await markPRDraft(token, session.repo_full_name, session.pr_number);
  } else {
    await markPRReady(token, session.repo_full_name, session.pr_number);
  }
  const pr_status = draft ? 'draft' : 'open';
  await service.app
    .service('sessions')
    .patch(session.id, { pr_status }, { provider: undefined, user: { id: session.user_id } });
  return { ok: true, pr_status };
}

export async function pull(service, _data, params) {
  const session = params.resolvedSession;
  if (isGlobalSession(session)) throw new BadRequest('Global sessions cannot pull');
  if (!session?.session_path) throw new BadRequest('Session has no worktree');
  if (!session.remote_branch) throw new BadRequest('No remote branch to pull');
  const cwd = resolveDataDirRelativePath(session.session_path);
  const user = await service.app.service('users').get(session.user_id, {});
  const auth = await sessionGitAuth(service.app, session, user);
  if (auth.mode === 'local') throw new BadRequest('This repository has no remote to pull from');
  if (auth.mode === 'github' && !auth.token) {
    throw new BadRequest('No GitHub token configured');
  }
  try {
    const result = await gitPull(cwd, session.remote_branch, auth);
    if (result?.message) {
      return { ok: true, message: result.message };
    }
    return { ok: true };
  } catch (err) {
    const message = err?.message || 'Pull failed';
    const conflict = /CONFLICT|conflict/i.test(message);
    const badRequest = new BadRequest(message);
    if (conflict) badRequest.data = { conflict: true };
    throw badRequest;
  }
}

export async function push(service, data, params) {
  const session = params.resolvedSession;
  if (isGlobalSession(session)) throw new BadRequest('Global sessions cannot push');
  if (!session?.session_path) throw new BadRequest('Session has no worktree');
  const requestId = data?.request_id ?? null;
  const pushEvent = {
    session_id: session.id,
    user_id: session.user_id,
    ...(requestId ? { request_id: requestId } : {}),
  };
  service.emit('push:start', pushEvent);
  let pushOk = false;
  let pushFailure = null;
  let imageAttachmentFailures = [];
  try {
    const cwd = resolveDataDirRelativePath(session.session_path);
    const user = await service.app.service('users').get(session.user_id, {});
    const token = getGithubToken(user);
    const auth = await sessionGitAuth(service.app, session, user);
    if (auth.mode === 'local') throw new BadRequest('This repository has no remote to push to');
    if (auth.mode === 'github' && !auth.token) {
      throw new BadRequest('No GitHub token configured');
    }
    const forceMode = data?.force_mode ?? data?.forceMode ?? (data?.force ? 'lease' : null);
    const forceGit = forceMode === 'lease' || forceMode === 'force';
    const branch = data?.branch || session.remote_branch || session.local_branch || null;
    const requestedBranch = data?.branch ?? null;
    const sessionBranch = session.remote_branch || session.local_branch || null;
    const pushToAlternateBranch =
      requestedBranch != null &&
      requestedBranch !== sessionBranch &&
      (session.remote_branch == null || requestedBranch !== session.remote_branch);
    // Only governs creating a *new* PR; an existing PR is synced unless syncPr is false.
    const createPr = data?.createPr !== false;
    const syncPr = data?.syncPr !== false;
    const createNewPullRequest =
      data?.createNewPullRequest === true || data?.create_new_pull_request === true;
    const sourceBranch =
      typeof data?.source_branch === 'string' && data.source_branch.trim()
        ? data.source_branch.trim()
        : null;
    let commitsToPush = 0;
    if (!forceGit) {
      if (sourceBranch && branch) {
        commitsToPush = await gitCommitsToPush(cwd, branch, {
          missingOriginRefMeansUnpushed: true,
          localRef: sourceBranch,
        });
      } else if (pushToAlternateBranch && branch) {
        commitsToPush = await gitCommitsToPush(cwd, branch, {
          missingOriginRefMeansUnpushed: true,
        });
      } else {
        ({ commitsToPush } = await computeSessionGitStatus(session));
      }
    }
    const needsMetadataSync = syncPr && sessionNeedsPrMetadataSync(session);
    let pushedBranch = branch || session.remote_branch || session.local_branch;
    const isSessionBranchPush = session.remote_branch
      ? branch === session.remote_branch
      : branch === session.local_branch;
    if (sourceBranch && isSessionBranchPush) {
      await sessionPushWorktree.fastForwardWorktreeToSourceBranch(cwd, sourceBranch);
    }
    if (forceGit || commitsToPush > 0) {
      try {
        const result = await gitPush(cwd, auth, {
          branch,
          ...(sourceBranch ? { sourceBranch } : {}),
          force: forceMode === 'lease',
          forceOverwrite: forceMode === 'force',
        });
        pushedBranch = result.branch;
        if (isSessionBranchPush) {
          await service.app
            .service('sessions')
            .patch(
              session.id,
              { remote_branch: pushedBranch },
              { provider: undefined, user: { id: session.user_id } }
            );
        }
      } catch (err) {
        if (err.rejected) {
          const conflict = new BadRequest('Push failed due to a conflict');
          conflict.data = { conflict: true };
          throw conflict;
        }
        throw err;
      }
    } else if (
      !needsMetadataSync &&
      !session.pr_number &&
      !(createPr && (session.label || session.pr_description != null))
    ) {
      pushOk = true;
      return { ok: true };
    }
    const wantsPrSync =
      syncPr &&
      (session.pr_number || (createPr && (session.label || session.pr_description != null)));

    let prNumberForUpsert = session.pr_number;
    if (token && wantsPrSync && session.pr_number && session.repo_full_name) {
      let resolvedPrStatus = session.pr_status ?? null;
      if (!storedPrStatusSkipsGithubRefresh(resolvedPrStatus)) {
        try {
          resolvedPrStatus = await getPRStatus(token, session.repo_full_name, session.pr_number);
          if (resolvedPrStatus && resolvedPrStatus !== session.pr_status) {
            await service.app
              .service('sessions')
              .patch(
                session.id,
                { pr_status: resolvedPrStatus },
                { provider: undefined, user: { id: session.user_id } }
              );
          }
        } catch {
          // non-fatal — rely on stored status
        }
      }
      if (isTerminalPrStatus(resolvedPrStatus)) {
        if (!createNewPullRequest) {
          const err = new BadRequest(
            `Pull request #${session.pr_number} is ${resolvedPrStatus}. Create a new pull request to sync changes to GitHub.`
          );
          err.data = { merged_pr: true, pr_status: resolvedPrStatus };
          throw err;
        }
        prNumberForUpsert = null;
      }
    }

    if (wantsPrSync && token) {
      const head = pushedBranch || session.remote_branch || session.local_branch;
      let userPrefix = '';
      let currentBaseBranch;
      let existingPrBody = '';
      if (session.pr_number) {
        try {
          const existingPr = await getOpenPRByNumber(
            token,
            session.repo_full_name,
            session.pr_number
          );
          existingPrBody = existingPr?.body ?? '';
          userPrefix = splitPrBody(existingPrBody).userPrefix;
          currentBaseBranch = existingPr?.base?.ref;
        } catch {
          // non-fatal — proceed without user prefix
        }
      }
      const baguetteConfig = session.session_path
        ? await loadBaguetteConfig(resolveDataDirRelativePath(session.session_path))
        : null;
      const previewUrl = getSessionPreviewUrl(session, baguetteConfig);
      const usageLines = await loadSessionFooterUsageLines(service.app.get('db'), session);
      const title = session.label || session.repo_full_name;
      let body = buildPrBody(
        userPrefix,
        withDescriptionLink(session.id, session.pr_description ?? ''),
        buildSessionFooter(session, { previewUrl, usageLines })
      );
      const hasImagePlaceholders = hasSessionImagePlaceholders(body);
      if (hasImagePlaceholders && prNumberForUpsert) {
        ({ body, failures: imageAttachmentFailures } = await service.resolvePrImagePlaceholders(
          session,
          token,
          prNumberForUpsert,
          body,
          existingPrBody
        ));
      }
      const pr = await upsertPR(token, {
        repoFullName: session.repo_full_name,
        prNumber: prNumberForUpsert,
        title,
        body,
        head: prNumberForUpsert ? undefined : head,
        baseBranch: session.base_branch,
        currentBaseBranch,
      });
      if (!prNumberForUpsert) {
        await service.app
          .service('sessions')
          .patch(
            session.id,
            { pr_url: pr.url, pr_number: pr.number, pr_status: 'open' },
            { provider: undefined, user: { id: session.user_id } }
          );
        if (hasImagePlaceholders) {
          // Images could only be attached once the PR existed — swap and sync one more time.
          const { body: resolvedBody, failures } = await service.resolvePrImagePlaceholders(
            session,
            token,
            pr.number,
            body,
            body
          );
          imageAttachmentFailures = failures;
          if (resolvedBody !== body) {
            await upsertPR(token, {
              repoFullName: session.repo_full_name,
              prNumber: pr.number,
              title,
              body: resolvedBody,
              baseBranch: session.base_branch,
            });
          }
        }
      }
      try {
        await groomSessionImages(service.app, session.id);
      } catch (err) {
        logger.warn(
          { err: err?.message, session_id: session.id },
          'Session image groom failed after PR description sync'
        );
      }
    }
    await service.app
      .service('sessions')
      .patch(
        session.id,
        { last_pushed_at: new Date().toISOString() },
        { provider: undefined, user: { id: session.user_id } }
      );
    pushOk = true;
    return { ok: true };
  } catch (err) {
    pushFailure = err;
    throw err;
  } finally {
    service.emit('push:complete', {
      ...pushEvent,
      ok: pushOk,
      ...(pushFailure && {
        message: pushFailure.message,
        conflict: Boolean(pushFailure.data?.conflict),
      }),
      ...(imageAttachmentFailures.length && { image_failures: imageAttachmentFailures }),
    });
    if (requestId) {
      try {
        const outcome = pushOk ? 'pushed' : 'failed';
        await persistGitPushApprovalOutcome(service.app, session, {
          requestId,
          outcome,
          errorMessage: pushFailure?.message ?? null,
        });
      } catch (err) {
        logger.warn(
          { err: err.message, sessionId: session.id, requestId },
          'Failed to persist GitPush approval outcome after push'
        );
      }
    }
  }
}

export async function recordGitPushApprovalOutcome(service, data, params) {
  const session = params.resolvedSession;
  const requestId = data?.request_id;
  const outcome = data?.outcome;
  if (!requestId || typeof requestId !== 'string') {
    throw new BadRequest('request_id is required');
  }
  if (!['canceled', 'pushed', 'failed'].includes(outcome)) {
    throw new BadRequest('outcome must be canceled, pushed, or failed');
  }
  const result = await persistGitPushApprovalOutcome(service.app, session, {
    requestId,
    outcome,
    errorMessage: data?.error_message ?? null,
  });
  return { ok: true, ...result };
}

/**
 * Resolves `{{image:…}}` placeholders the body still references and swaps
 * them for image URLs (GitHub-hosted asset URLs when image attach is
 * enabled, public image URLs otherwise). Unresolvable placeholders stay in
 * the body so the next push retries them. Returns the swapped body plus any
 * resolution failures so push can surface them.
 */
export async function resolvePrImagePlaceholders(
  service,
  session,
  token,
  prNumber,
  bodyWithPlaceholders,
  existingPrBody
) {
  let resolution = null;
  try {
    resolution = await service.app.service('session-images').resolveForPush(
      {
        session: { ...session, pr_number: prNumber },
        token,
        bodyWithPlaceholders,
        existingPrBody,
      },
      { user: { id: session.user_id }, provider: undefined }
    );
  } catch (err) {
    logger.warn({ err, session_id: session.id }, 'Resolving session image placeholders failed');
    return { body: bodyWithPlaceholders, failures: [] };
  }
  const failures = resolution?.failures ?? [];
  if (failures.length) {
    logger.warn(
      { session_id: session.id, failures },
      'Some session images could not be resolved for the PR'
    );
  }
  const resolvedById = resolution?.resolved ?? {};
  const body = interpolateSessionImagePlaceholders(
    bodyWithPlaceholders,
    (imageSlug) => resolvedById[imageSlug] ?? null
  );
  return { body, failures };
}

export async function getPrDetails(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.pr_number) throw new BadRequest('Session has no PR');
  const user = await service.app.service('users').get(session.user_id, {});
  const token = getGithubToken(user);
  if (!token) throw new BadRequest('No GitHub token configured');
  const pr = await getOpenPRByNumber(token, session.repo_full_name, session.pr_number);
  return { title: pr.title, body: pr.body ?? '' };
}

/**
 * Limited description projection for the standalone description page
 * (`/session/:id/description`, linked from the GitHub PR body).
 *
 * Any signed-in user may read it: the content mirrors the public PR body
 * (label, pr_description, and the images the description references are all
 * published on GitHub), so viewing does not require the session to be
 * shared. Returns only description fields — never worktree paths, agent
 * identity, or other session internals. `session_accessible` reports
 * whether the viewer may also open the full session (owner or shared).
 */
export async function getDescription(service, data, params) {
  const rawId = data != null && typeof data === 'object' ? data.id : data;
  const sessionId = Number.parseInt(rawId, 10);
  if (!Number.isInteger(sessionId)) throw new NotFound('Session not found');
  const db = service.app.get('db');
  const session = await db('sessions').where({ id: sessionId }).first();
  if (!session) throw new NotFound('Session not found');

  const prDescription = session.pr_description ?? '';
  const imageSlugs = findSessionImagePlaceholders(prDescription);
  const images = imageSlugs.length
    ? await db('session_images')
        .where({ session_id: session.id })
        .whereIn('image_slug', imageSlugs)
        .select('id', 'image_slug', 'file_ext', 'alt_text', 'github_url', 'media_type')
    : [];

  const viewerId = params?.user?.id ?? null;
  return {
    id: session.id,
    label: session.label,
    repo_full_name: session.repo_full_name,
    pr_description: prDescription,
    session_accessible:
      viewerId != null && (session.user_id === viewerId || Boolean(session.is_shared)),
    images,
  };
}
