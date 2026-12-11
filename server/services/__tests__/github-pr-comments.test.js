import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createPRComment,
  createPRLineComment,
  createPRReview,
  getPRComments,
  editPRComment,
} from '../github.js';
import { GITHUB_REF_WORD_JOINER } from '../../../shared/agent-display-title.js';

vi.mock('../github-api.js', () => ({
  githubFetch: vi.fn(),
}));

import { githubFetch } from '../github-api.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe('getPRComments', () => {
  afterEach(() => {
    vi.mocked(githubFetch).mockReset();
  });

  it('returns issue thread comments and review summaries in issueComments', async () => {
    vi.mocked(githubFetch).mockImplementation((url) => {
      if (url.includes('/issues/42/comments')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 1,
              user: { login: 'alice' },
              body: 'Please fix tests',
              created_at: '2026-01-02T00:00:00Z',
              html_url: 'https://github.com/o/r/issues/42#issuecomment-1',
            },
          ])
        );
      }
      if (url.includes('/pulls/42/reviews')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 99,
              user: { login: 'bob' },
              body: 'LGTM with nits',
              state: 'COMMENTED',
              submitted_at: '2026-01-03T00:00:00Z',
              html_url: 'https://github.com/o/r/pull/42#review-99',
            },
            { id: 100, user: { login: 'bob' }, body: '', state: 'COMMENTED', submitted_at: null },
          ])
        );
      }
      if (url.includes('/pulls/42/comments')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 2,
              user: { login: 'carol' },
              body: 'nit here',
              path: 'src/a.js',
              line: 4,
              created_at: '2026-01-04T00:00:00Z',
              html_url: 'https://github.com/o/r/pull/42#discussion_r2',
            },
          ])
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    });

    const result = await getPRComments('token', 'o/r', 42);
    expect(result.warnings).toBeUndefined();
    expect(result.issueComments).toHaveLength(2);
    expect(result.issueComments[0]).toMatchObject({ id: 1, commentType: 'issue' });
    expect(result.issueComments[1]).toMatchObject({ id: 99, commentType: 'review_body' });
    expect(result.reviewComments).toHaveLength(1);
    expect(result.reviewComments[0]).toMatchObject({
      id: 2,
      commentType: 'review',
      path: 'src/a.js',
    });
  });

  it('omits comments marked viewed with an eyes reaction', async () => {
    vi.mocked(githubFetch).mockImplementation((url) => {
      if (url.includes('/issues/')) {
        return Promise.resolve(
          jsonResponse([
            { id: 1, body: 'seen', reactions: { eyes: 1 }, created_at: '2026-01-01T00:00:00Z' },
            { id: 2, body: 'new', created_at: '2026-01-02T00:00:00Z' },
          ])
        );
      }
      return Promise.resolve(jsonResponse([]));
    });

    const result = await getPRComments('token', 'o/r', 42);
    expect(result.issueComments.map((c) => c.id)).toEqual([2]);
  });

  it('surfaces a warning when the issues API fails but still returns review bodies', async () => {
    vi.mocked(githubFetch).mockImplementation((url) => {
      if (url.includes('/issues/42/comments')) {
        return Promise.resolve(new Response('Forbidden', { status: 403 }));
      }
      if (url.includes('/pulls/42/reviews')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 50,
              user: { login: 'rev' },
              body: 'Summary only',
              state: 'COMMENTED',
              submitted_at: '2026-01-05T00:00:00Z',
              html_url: 'https://github.com/o/r/pull/42#review-50',
            },
          ])
        );
      }
      return Promise.resolve(jsonResponse([]));
    });

    const result = await getPRComments('token', 'o/r', 42);
    expect(result.warnings?.length).toBeGreaterThan(0);
    expect(result.issueComments).toHaveLength(1);
    expect(result.issueComments[0]).toMatchObject({ commentType: 'review_body', id: 50 });
  });
});

describe('editPRComment', () => {
  afterEach(() => {
    vi.mocked(githubFetch).mockReset();
  });

  const baguetteBody = '*Posted by baguette - Claude, session 1:*\n\nold';
  const ME = { id: 1, login: 'me' };
  const ownComment = (id) => ({ id, user: ME, body: baguetteBody });

  /** Routes GET /user, the comment GET, and the PATCH; `comment` is what GitHub returns. */
  const mockGithub = (comment, patched) =>
    vi.mocked(githubFetch).mockImplementation((url, opts) => {
      if (url.endsWith('/user')) return Promise.resolve(jsonResponse(ME));
      if (opts?.method === 'PATCH') return Promise.resolve(jsonResponse(patched));
      return Promise.resolve(jsonResponse(comment));
    });

  it('patches an issue comment posted by Baguette', async () => {
    mockGithub(ownComment(7), { id: 7, html_url: 'u', body: 'new' });

    const result = await editPRComment('tok', 'o/r', 7, 'issue', 'new');

    expect(result).toEqual({ id: 7, url: 'u', body: 'new' });
    const patch = vi.mocked(githubFetch).mock.calls.find(([, o]) => o?.method === 'PATCH');
    expect(patch[0]).toBe('https://api.github.com/repos/o/r/issues/comments/7');
    expect(JSON.parse(patch[1].body)).toEqual({ body: 'new' });
  });

  it('uses the pulls endpoint for inline review comments', async () => {
    mockGithub(ownComment(8), { id: 8, html_url: 'u', body: 'new' });

    await editPRComment('tok', 'o/r', 8, 'review', 'new');

    const urls = vi
      .mocked(githubFetch)
      .mock.calls.map(([u]) => u)
      .filter((u) => !u.endsWith('/user'));
    expect(urls.every((u) => u === 'https://api.github.com/repos/o/r/pulls/comments/8')).toBe(true);
  });

  it('surfaces a failed comment lookup without patching', async () => {
    vi.mocked(githubFetch).mockImplementation((url) =>
      Promise.resolve(
        url.endsWith('/user')
          ? jsonResponse(ME)
          : { ok: false, status: 404, text: () => Promise.resolve('Not Found') }
      )
    );

    await expect(editPRComment('tok', 'o/r', 12, 'issue', 'new')).rejects.toThrow(
      'Failed to load comment: 404 Not Found'
    );
    expect(vi.mocked(githubFetch).mock.calls.some(([, o]) => o?.method === 'PATCH')).toBe(false);
  });

  it('surfaces a failed PATCH', async () => {
    vi.mocked(githubFetch).mockImplementation((url, opts) => {
      if (url.endsWith('/user')) return Promise.resolve(jsonResponse(ME));
      if (opts?.method === 'PATCH') {
        return Promise.resolve({ ok: false, status: 422, text: () => Promise.resolve('bad') });
      }
      return Promise.resolve(jsonResponse(ownComment(13)));
    });

    await expect(editPRComment('tok', 'o/r', 13, 'issue', 'new')).rejects.toThrow(
      'Failed to edit comment: 422 bad'
    );
  });

  it('refuses to edit another user’s comment', async () => {
    mockGithub({ id: 10, user: { id: 2, login: 'someone-else' }, body: baguetteBody });

    await expect(editPRComment('tok', 'o/r', 10, 'issue', 'new')).rejects.toThrow(
      'Only comments posted by the authenticated user can be edited.'
    );
    expect(vi.mocked(githubFetch).mock.calls.some(([, o]) => o?.method === 'PATCH')).toBe(false);
  });

  it('escapes issue-reference hashes in the patched body', async () => {
    mockGithub(ownComment(20), { id: 20, html_url: 'u', body: 'x' });

    await editPRComment('tok', 'o/r', 20, 'issue', 'See review issue #12');

    const patch = vi.mocked(githubFetch).mock.calls.find(([, o]) => o?.method === 'PATCH');
    expect(JSON.parse(patch[1].body).body).toBe(`See review issue #${GITHUB_REF_WORD_JOINER}12`);
  });
});

describe('createPRComment hash escaping', () => {
  afterEach(() => {
    vi.mocked(githubFetch).mockReset();
  });

  it('inserts word joiners for #N refs in the posted body', async () => {
    vi.mocked(githubFetch).mockResolvedValue(jsonResponse({ id: 1, html_url: 'u', body: 'x' }));
    await createPRComment('tok', 'o/r', 5, 'Fixes #12\n\n## Notes');
    const post = vi.mocked(githubFetch).mock.calls[0];
    expect(JSON.parse(post[1].body).body).toBe(`Fixes #${GITHUB_REF_WORD_JOINER}12\n\n## Notes`);
  });

  it('leaves fenced and inline code untouched', async () => {
    vi.mocked(githubFetch).mockResolvedValue(jsonResponse({ id: 2, html_url: 'u', body: 'x' }));
    const body = 'PR `#34` and block:\n```\n#56\n```';
    await createPRComment('tok', 'o/r', 5, body);
    expect(JSON.parse(vi.mocked(githubFetch).mock.calls[0][1].body).body).toBe(body);
  });
});

describe('createPRLineComment hash escaping', () => {
  afterEach(() => {
    vi.mocked(githubFetch).mockReset();
  });

  it('escapes hash refs in inline comment bodies', async () => {
    vi.mocked(githubFetch).mockResolvedValue(
      jsonResponse({ id: 3, html_url: 'u', body: 'x', path: 'a.js', line: 1 })
    );
    await createPRLineComment('tok', 'o/r', 5, {
      body: 'Related to #99',
      path: 'a.js',
      line: 1,
      commitId: 'sha',
    });
    expect(JSON.parse(vi.mocked(githubFetch).mock.calls[0][1].body).body).toBe(
      `Related to #${GITHUB_REF_WORD_JOINER}99`
    );
  });
});

describe('createPRReview hash escaping', () => {
  afterEach(() => {
    vi.mocked(githubFetch).mockReset();
  });

  it('escapes review summary and inline comment bodies', async () => {
    vi.mocked(githubFetch).mockResolvedValue(
      jsonResponse({ id: 4, state: 'COMMENTED', body: 'x' })
    );
    await createPRReview(
      'tok',
      'o/r',
      5,
      'COMMENT',
      'Summary for #7',
      [{ body: 'nit on #8', path: 'b.js', line: 2 }],
      'sha'
    );
    const payload = JSON.parse(vi.mocked(githubFetch).mock.calls[0][1].body);
    expect(payload.body).toBe(`Summary for #${GITHUB_REF_WORD_JOINER}7`);
    expect(payload.comments[0].body).toBe(`nit on #${GITHUB_REF_WORD_JOINER}8`);
  });
});
