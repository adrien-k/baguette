import { githubFetch } from '../github-api.js';
import { escapeGithubHashRefs } from '../../../shared/agent-display-title.js';

/**
 * Returns the first open PR whose head is `owner:branch` for this repo, or null.
 * @returns {Promise<null | { number: number, html_url: string, title: string, base_ref: string, draft: boolean }>}
 */
export async function getOpenPR(token, repoFullName, branch) {
  if (!token) return null;
  const [owner] = repoFullName.split('/');
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=open&per_page=1`,
    { token }
  );
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) return null;
  const pr = data[0];
  return {
    number: pr.number,
    html_url: pr.html_url,
    title: pr.title,
    body: pr.body ?? null,
    base_ref: pr.base.ref,
    draft: Boolean(pr.draft),
  };
}

/**
 * Fetches the current status of a pull request.
 * @returns {'open' | 'draft' | 'closed' | 'merged'}
 */
export async function getPRStatus(token, repoFullName, prNumber) {
  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`, {
    token,
  });
  if (!res.ok) throw new Error('Failed to fetch PR status');
  const data = await res.json();
  if (data.merged) return 'merged';
  if (data.state === 'closed') return 'closed';
  if (data.draft) return 'draft';
  return 'open';
}

async function fetchPullRequestNodeId(token, repoFullName, prNumber) {
  const prRes = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`,
    { token }
  );
  if (!prRes.ok) throw new Error('Failed to fetch PR node ID');
  const { node_id } = await prRes.json();
  if (!node_id) throw new Error('Failed to fetch PR node ID');
  return node_id;
}

async function runPullRequestGraphqlMutation(token, query, nodeId, errorMessage) {
  const gqlRes = await githubFetch('https://api.github.com/graphql', {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      variables: { id: nodeId },
    }),
  });
  if (!gqlRes.ok) throw new Error(errorMessage);
  const gqlData = await gqlRes.json();
  if (gqlData.errors?.length) throw new Error(gqlData.errors[0].message);
}

/**
 * Converts a draft PR to ready for review via the GitHub GraphQL API.
 */
export async function markPRReady(token, repoFullName, prNumber) {
  const node_id = await fetchPullRequestNodeId(token, repoFullName, prNumber);
  await runPullRequestGraphqlMutation(
    token,
    `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
    node_id,
    'Failed to mark PR as ready for review'
  );
}

/**
 * Closes an open or draft pull request via the GitHub API.
 */
export async function closePR(token, repoFullName, prNumber) {
  await setPullRequestState(token, repoFullName, prNumber, 'closed', 'Failed to close PR');
}

/**
 * Reopens a closed (not merged) pull request via the GitHub API.
 */
export async function reopenPR(token, repoFullName, prNumber) {
  await setPullRequestState(token, repoFullName, prNumber, 'open', 'Failed to reopen PR');
}

async function setPullRequestState(token, repoFullName, prNumber, state, errorMessage) {
  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`, {
    method: 'PATCH',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || errorMessage);
  }
}

export async function markPRDraft(token, repoFullName, prNumber) {
  const node_id = await fetchPullRequestNodeId(token, repoFullName, prNumber);
  await runPullRequestGraphqlMutation(
    token,
    `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
    node_id,
    'Failed to mark PR as draft'
  );
}

/**
 * Squash-merges a pull request via the GitHub API.
 */
export async function mergePR(token, repoFullName, prNumber) {
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}/merge`,
    {
      method: 'PUT',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merge_method: 'squash' }),
    }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || 'Failed to merge PR');
  }
}

/**
 * Fetches a single PR by number. Throws if not found or request fails.
 * @returns {{ number, html_url, title, body, state, draft, author, head: { ref }, base: { ref }, labels, created_at, updated_at, merged_at }}
 */
export async function getOpenPRByNumber(token, repoFullName, prNumber) {
  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`, {
    token,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to fetch PR #${prNumber}: ${res.status} ${text}`);
  }
  const data = await res.json();
  return {
    number: data.number,
    html_url: data.html_url,
    title: data.title,
    body: data.body || '',
    state: data.state,
    draft: data.draft,
    author: data.user?.login,
    head: { ref: data.head.ref },
    base: { ref: data.base.ref },
    labels: data.labels?.map((l) => l.name) ?? [],
    created_at: data.created_at,
    updated_at: data.updated_at,
    merged_at: data.merged_at,
  };
}

/** @param {object} c GitHub comment or review payload with optional reactions. */
function isUnviewedPrComment(c) {
  return !((c.reactions?.eyes ?? 0) > 0);
}

/**
 * Paginated GitHub list endpoint; returns all items or failure metadata for page 1.
 * @returns {Promise<{ ok: true, items: object[] } | { ok: false, status: number, text: string }>}
 */
async function fetchGithubListPages(url, token, accept) {
  const items = [];
  let page = 1;
  while (true) {
    const separator = url.includes('?') ? '&' : '?';
    const res = await githubFetch(`${url}${separator}per_page=100&page=${page}`, {
      token,
      accept,
    });
    if (!res.ok) {
      if (page === 1) {
        const text = await res.text().catch(() => '');
        return { ok: false, status: res.status, text };
      }
      break;
    }
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) break;
    items.push(...data);
    if (data.length < 100) break;
    page++;
  }
  return { ok: true, items };
}

/**
 * Lists comments on a PR: the conversation thread plus inline review comments on the diff.
 *
 * GitHub stores every pull request as an issue (same numeric id). Comments on the main PR
 * “Conversation” tab are therefore **issue comments** (`/issues/{n}/comments`), not pull
 * comments. Submitted PR reviews with a summary body (`/pulls/{n}/reviews`) also appear on
 * the conversation timeline but are not issue comments. Inline feedback on files uses the
 * pull review comments API (`/pulls/{n}/comments`).
 *
 * @returns {{ issueComments: object[], reviewComments: object[], warnings?: string[] }}
 */
export async function getPRComments(token, repoFullName, prNumber) {
  const ghAccept = 'application/vnd.github+json';
  const base = `https://api.github.com/repos/${repoFullName}`;
  const mapIssueComment = (c) => ({
    id: c.id,
    commentType: 'issue',
    user: c.user?.login,
    body: c.body,
    created_at: c.created_at,
    html_url: c.html_url,
  });
  const mapReviewBody = (r) => ({
    id: r.id,
    commentType: 'review_body',
    user: r.user?.login,
    body: r.body,
    state: r.state,
    created_at: r.submitted_at,
    html_url: r.html_url,
  });
  const mapReviewComment = (c) => ({
    id: c.id,
    commentType: 'review',
    user: c.user?.login,
    body: c.body,
    path: c.path,
    line: c.line ?? c.original_line,
    created_at: c.created_at,
    html_url: c.html_url,
  });

  const [issueResult, reviewResult, reviewsResult] = await Promise.all([
    fetchGithubListPages(`${base}/issues/${prNumber}/comments`, token, ghAccept),
    fetchGithubListPages(`${base}/pulls/${prNumber}/comments`, token, ghAccept),
    fetchGithubListPages(`${base}/pulls/${prNumber}/reviews`, token, ghAccept),
  ]);

  const warnings = [];
  if (!issueResult.ok) {
    warnings.push(
      `Could not load PR conversation comments via the issues API (HTTP ${issueResult.status}).` +
        (issueResult.text ? ` ${issueResult.text}` : '') +
        ' Ensure the GitHub App has repository Issues read access.'
    );
  }
  if (!reviewResult.ok) {
    warnings.push(
      `Could not load inline review comments (HTTP ${reviewResult.status}).` +
        (reviewResult.text ? ` ${reviewResult.text}` : '')
    );
  }

  const threadComments = issueResult.ok
    ? issueResult.items.filter(isUnviewedPrComment).map(mapIssueComment)
    : [];
  const reviewBodies = reviewsResult.ok
    ? reviewsResult.items
        .filter((r) => r.body?.trim())
        .filter(isUnviewedPrComment)
        .map(mapReviewBody)
    : [];
  const issueComments = [...threadComments, ...reviewBodies].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  const reviewComments = reviewResult.ok
    ? reviewResult.items.filter(isUnviewedPrComment).map(mapReviewComment)
    : [];

  return warnings.length > 0
    ? { issueComments, reviewComments, warnings }
    : { issueComments, reviewComments };
}

/**
 * Adds a reaction to a PR comment (issue comment, inline review comment, or review summary).
 * @param {'issue'|'review'|'review_body'} commentType
 * @param {string} content - GitHub reaction type, e.g. 'eyes'
 * @param {number} [prNumber] - Required when commentType is `review_body`
 */
export async function addReactionToComment(
  token,
  repoFullName,
  commentId,
  commentType,
  content = 'eyes',
  prNumber = null
) {
  let endpoint;
  if (commentType === 'review') {
    endpoint = `https://api.github.com/repos/${repoFullName}/pulls/comments/${commentId}/reactions`;
  } else if (commentType === 'review_body') {
    if (!prNumber) throw new Error('prNumber is required for review_body reactions');
    endpoint = `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}/reviews/${commentId}/reactions`;
  } else {
    endpoint = `https://api.github.com/repos/${repoFullName}/issues/comments/${commentId}/reactions`;
  }
  const res = await githubFetch(endpoint, {
    method: 'POST',
    token,
    accept: 'application/vnd.github+json',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to add reaction: ${res.status} ${text}`);
  }
  return res.json();
}

/**
 * Posts an issue comment on a PR.
 * @returns {{ id, url, body }}
 */
function escapePrCommentBody(body) {
  return escapeGithubHashRefs(body);
}

export async function createPRComment(token, repoFullName, prNumber, body) {
  const escapedBody = escapePrCommentBody(body);
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/issues/${prNumber}/comments`,
    {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: escapedBody }),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to post PR comment: ${res.status} ${text}`);
  }
  const data = await res.json();
  return { id: data.id, url: data.html_url, body: data.body };
}

/**
 * Edits a comment previously posted by the authenticated user. Refuses comments written by anyone
 * else.
 * @param {'issue' | 'review'} commentType - conversation comment or inline review comment
 * @returns {{ id, url, body }}
 */
export async function editPRComment(token, repoFullName, commentId, commentType, body) {
  const base =
    commentType === 'review'
      ? `https://api.github.com/repos/${repoFullName}/pulls/comments/${commentId}`
      : `https://api.github.com/repos/${repoFullName}/issues/comments/${commentId}`;
  const getRes = await githubFetch(base, { token });
  if (!getRes.ok) {
    const text = await getRes.text().catch(() => '');
    throw new Error(`Failed to load comment: ${getRes.status} ${text}`);
  }
  const existing = await getRes.json();
  const meRes = await githubFetch('https://api.github.com/user', { token });
  if (!meRes.ok) {
    const text = await meRes.text().catch(() => '');
    throw new Error(`Failed to load GitHub user: ${meRes.status} ${text}`);
  }
  const me = await meRes.json();
  if (existing.user?.id == null || existing.user.id !== me.id) {
    throw new Error('Only comments posted by the authenticated user can be edited.');
  }
  const escapedBody = escapePrCommentBody(body);
  const res = await githubFetch(base, {
    method: 'PATCH',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: escapedBody }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to edit comment: ${res.status} ${text}`);
  }
  const data = await res.json();
  return { id: data.id, url: data.html_url, body: data.body };
}

/**
 * Posts an inline review comment on a specific line of a PR.
 * @returns {{ id, url, body }}
 */
export async function createPRLineComment(
  token,
  repoFullName,
  prNumber,
  { body, path, line, commitId, side = 'RIGHT' }
) {
  const escapedBody = escapePrCommentBody(body);
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}/comments`,
    {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: escapedBody, path, line, commit_id: commitId, side }),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to post inline PR comment: ${res.status} ${text}`);
  }
  const data = await res.json();
  return { id: data.id, url: data.html_url, body: data.body, path: data.path, line: data.line };
}

/**
 * Submits a PR review.
 * @param {string} event - 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'
 * @param {Array<{body, path, line, side?}>} [comments] - Optional inline comments to include in the review
 * @param {string} [commitId] - Required when comments are provided
 * @returns {{ id, state, body }}
 */
export async function createPRReview(
  token,
  repoFullName,
  prNumber,
  event,
  body,
  comments = [],
  commitId = null
) {
  const payload = { body: escapePrCommentBody(body), event };
  if (comments.length > 0) {
    payload.comments = comments.map((c) => ({
      path: c.path,
      line: c.line,
      body: escapePrCommentBody(c.body),
      side: c.side || 'RIGHT',
    }));
    if (commitId) payload.commit_id = commitId;
  }
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}/reviews`,
    {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to submit PR review: ${res.status} ${text}`);
  }
  const data = await res.json();
  return { id: data.id, state: data.state, body: data.body };
}

/**
 * GitHub emits a second pull_request.synchronize when a PATCH includes `base`,
 * even if the branch name is unchanged and a git push just updated HEAD.
 * Only retarget when the desired base differs from the PR's current base.
 */
export function prBasePatchField(baseBranch, currentBaseBranch) {
  if (!baseBranch || !currentBaseBranch || baseBranch === currentBaseBranch) return undefined;
  return baseBranch;
}

/**
 * Create or update a pull request via the GitHub API.
 * @returns {{ url: string, number: number }}
 */
export async function upsertPR(
  token,
  { repoFullName, prNumber, title, body, head, baseBranch, currentBaseBranch, reopen = false }
) {
  if (prNumber) {
    const patchBody = { title, body };
    if (reopen) patchBody.state = 'open';
    const base = prBasePatchField(baseBranch, currentBaseBranch);
    if (base) patchBody.base = base;
    const res = await githubFetch(
      `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`,
      {
        method: 'PATCH',
        token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody),
      }
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub PATCH failed: ${text}`);
    }
    const data = await res.json();
    return { url: data.html_url, number: data.number };
  }

  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/pulls`, {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, body, head, base: baseBranch, draft: true }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub POST failed: ${text}`);
  }
  const data = await res.json();
  return { url: data.html_url, number: data.number };
}

export async function listRepoPRs(
  token,
  repoFullName,
  { state = 'open', author, label, base, text } = {}
) {
  if (author || label || text) {
    const parts = ['is:pr', `repo:${repoFullName}`, `is:${state}`];
    if (author) parts.push(`author:${author}`);
    if (label) parts.push(`label:${label}`);
    if (text) parts.push(text);
    const q = encodeURIComponent(parts.join(' '));
    const res = await githubFetch(
      `https://api.github.com/search/issues?q=${q}&per_page=30&sort=updated`,
      { token }
    );
    if (!res.ok) throw new Error(`GitHub API error: ${await res.text()}`);
    const data = await res.json();
    return data.items.map((pr) => ({
      number: pr.number,
      title: pr.title,
      author: pr.user?.login,
      state: pr.state,
      html_url: pr.html_url,
      labels: pr.labels?.map((l) => l.name) ?? [],
      updated_at: pr.updated_at,
    }));
  }

  const params = new URLSearchParams({ state, sort: 'updated', per_page: '50' });
  if (base) params.set('base', base);
  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/pulls?${params}`, {
    token,
  });
  if (!res.ok) throw new Error(`GitHub API error: ${await res.text()}`);
  const prs = await res.json();
  return prs.map((pr) => ({
    number: pr.number,
    title: pr.title,
    author: pr.user?.login,
    state: pr.state,
    html_url: pr.html_url,
    draft: pr.draft,
    head: pr.head.ref,
    base: pr.base.ref,
    labels: pr.labels?.map((l) => l.name) ?? [],
    updated_at: pr.updated_at,
  }));
}

export async function addLabelsToPR(token, repoFullName, prNumber, labels) {
  const res = await githubFetch(
    `https://api.github.com/repos/${repoFullName}/issues/${prNumber}/labels`,
    { method: 'POST', token, body: JSON.stringify({ labels }) }
  );
  if (!res.ok) throw new Error(`GitHub API error: ${await res.text()}`);
  const data = await res.json();
  return data.map((l) => l.name);
}
