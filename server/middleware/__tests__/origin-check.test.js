import { describe, it, expect } from 'vitest';
import { createOriginCheckMiddleware } from '../origin-check.js';

describe('createOriginCheckMiddleware', () => {
  const middleware = createOriginCheckMiddleware({ publicHost: 'https://example.com' });

  function run({ method = 'POST', path = '/api/sessions', headers = {} } = {}, mw = middleware) {
    const res = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
    let nexted = false;
    mw({ method, path, url: path, headers }, res, () => {
      nexted = true;
    });
    return { nexted, res };
  }

  it.each(['GET', 'HEAD', 'OPTIONS'])('allows safe %s requests from any origin', (method) => {
    const withOrigin = run({ method, headers: { origin: 'https://session-abc123.example.com' } });
    expect(withOrigin.nexted).toBe(true);
    expect(withOrigin.res.statusCode).toBeNull();

    const withFetchSite = run({ method, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(withFetchSite.nexted).toBe(true);
    expect(withFetchSite.res.statusCode).toBeNull();
  });

  it('rejects POST from a preview subdomain Origin with 403', () => {
    const { nexted, res } = run({
      method: 'POST',
      headers: { origin: 'https://session-abc123.example.com' },
    });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Cross-origin request forbidden' });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'rejects %s from mismatched or null Origin with 403',
    (method) => {
      for (const origin of ['https://code.example.com', 'https://evil.com', 'null', '']) {
        const { nexted, res } = run({ method, headers: { origin } });
        expect(nexted).toBe(false);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ error: 'Cross-origin request forbidden' });
      }
    }
  );

  it('allows POST when Origin matches publicHost origin', () => {
    const { nexted, res } = run({
      method: 'POST',
      headers: { origin: 'https://example.com' },
    });
    expect(nexted).toBe(true);
    expect(res.statusCode).toBeNull();
  });

  it('allows POST when Origin matches the request Host (nested Baguette preview)', () => {
    const { nexted, res } = run({
      method: 'POST',
      headers: {
        origin: 'https://session-abcd-app.example.com',
        host: 'session-abcd-app.example.com',
      },
    });
    expect(nexted).toBe(true);
    expect(res.statusCode).toBeNull();
  });

  it('rejects POST when Origin hostname matches Host but scheme does not match publicHost', () => {
    const { nexted, res } = run({
      method: 'POST',
      headers: {
        origin: 'http://example.com',
        host: 'example.com',
      },
    });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  it('normalizes publicHost with a path or port when comparing Origin', () => {
    const devMiddleware = createOriginCheckMiddleware({
      publicHost: 'http://localhost:5173/app',
    });
    const allowed = run(
      { method: 'POST', headers: { origin: 'http://localhost:5173' } },
      devMiddleware
    );
    expect(allowed.nexted).toBe(true);

    const rejected = run(
      { method: 'POST', headers: { origin: 'http://session-1.localhost:5173' } },
      devMiddleware
    );
    expect(rejected.nexted).toBe(false);
    expect(rejected.res.statusCode).toBe(403);
  });

  it.each(['same-site', 'cross-site', 'Same-Site'])(
    'rejects POST with no Origin when Sec-Fetch-Site is %s',
    (secFetchSite) => {
      const { nexted, res } = run({
        method: 'POST',
        headers: { 'sec-fetch-site': secFetchSite },
      });
      expect(nexted).toBe(false);
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: 'Cross-origin request forbidden' });
    }
  );

  it.each(['same-origin', 'none'])(
    'allows POST with no Origin when Sec-Fetch-Site is %s',
    (secFetchSite) => {
      const { nexted, res } = run({
        method: 'POST',
        headers: { 'sec-fetch-site': secFetchSite },
      });
      expect(nexted).toBe(true);
      expect(res.statusCode).toBeNull();
    }
  );

  it('allows POST when both Origin and Sec-Fetch-Site are absent (non-browser client)', () => {
    const { nexted, res } = run({ method: 'POST', headers: {} });
    expect(nexted).toBe(true);
    expect(res.statusCode).toBeNull();
  });

  it.each(['/api/mcp'])('exempts POST %s from Origin and Sec-Fetch-Site checks', (path) => {
    const withOrigin = run({
      method: 'POST',
      path,
      headers: { origin: 'https://session-abc123.example.com' },
    });
    expect(withOrigin.nexted).toBe(true);
    expect(withOrigin.res.statusCode).toBeNull();

    const withFetchSite = run({
      method: 'POST',
      path,
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(withFetchSite.nexted).toBe(true);
    expect(withFetchSite.res.statusCode).toBeNull();
  });

  it('does not exempt non-POST methods on exempt paths', () => {
    const { nexted, res } = run({
      method: 'PUT',
      path: '/api/mcp',
      headers: { origin: 'https://evil.com' },
    });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(403);
  });
});
