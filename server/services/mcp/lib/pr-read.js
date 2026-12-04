import { getGithubToken } from '../../agent-settings.js';
import { getOpenPRByNumber, splitPrBody } from '../../github.js';

function normalizePrNumber(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

/**
 * Read PR metadata for a repo session (any owned session when called from global/external MCP).
 * @param {object} app
 * @param {object} session - full sessions row
 * @param {{ prNumber?: number | string }} [options]
 */
export async function readPrForSession(app, session, options = {}) {
  const prNumber =
    normalizePrNumber(options.prNumber) ?? normalizePrNumber(session.pr_number) ?? null;
  const result = {
    session_id: session.id,
    pr_url: session.pr_url ?? null,
    pr_number: prNumber,
    branch: session.remote_branch || session.local_branch || null,
    title: null,
    description: null,
  };
  if (prNumber == null && !result.pr_url) {
    result.message =
      'No pull request exists yet. Commit your changes, set label and description with UpdateSession, and push from the UI or enable auto-push.';
    return result;
  }
  const user = await app.service('users').get(session.user_id, {});
  const token = getGithubToken(user);
  if (token && prNumber && session.repo_full_name) {
    const pr = await getOpenPRByNumber(token, session.repo_full_name, prNumber);
    if (pr.html_url) result.pr_url = pr.html_url;
    result.pr_number = pr.number ?? prNumber;
    result.title = pr.title;
    result.description = splitPrBody(pr.body).baguetteContent;
    if (pr.head?.ref) result.branch = pr.head.ref;
    result.pr = pr;
  }
  return result;
}
