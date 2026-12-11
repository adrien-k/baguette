import { describe, it, expect, vi } from 'vitest';
import { runCodexConnectivityTest } from '../connectivity.js';

describe('runCodexConnectivityTest', () => {
  it('returns ok=true with auth and model checks when the session opens', async () => {
    const fakeClient = {
      initialize: vi.fn().mockResolvedValue({
        agentInfo: { name: 'codex-acp', version: '2.13.0' },
      }),
      authenticate: vi.fn(),
      newSession: vi.fn().mockResolvedValue({
        sessionId: 'sess-1',
        configOptions: [
          {
            id: 'model',
            type: 'select',
            options: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
          },
        ],
      }),
      closeSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const result = await runCodexConnectivityTest(null, {
      spawnClient: () => fakeClient,
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual(['gpt-5.3-codex']);
    expect(result.checks).toEqual([
      expect.objectContaining({ id: 'cli', ok: true, detail: 'codex-acp v2.13.0' }),
      expect.objectContaining({ id: 'auth', ok: true, detail: 'Using local Codex login' }),
      expect.objectContaining({ id: 'models', ok: true, detail: '1 model available' }),
    ]);
    expect(fakeClient.closeSession).toHaveBeenCalledWith('sess-1');
    expect(fakeClient.close).toHaveBeenCalled();
  });

  it('reports CLI ENOENT with an install hint', async () => {
    const enoent = Object.assign(new Error('spawn codex-acp ENOENT'), { code: 'ENOENT' });
    const fakeClient = {
      initialize: vi.fn().mockRejectedValue(enoent),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const result = await runCodexConnectivityTest({}, { spawnClient: () => fakeClient });
    expect(result.ok).toBe(false);
    expect(result.checks[0]).toMatchObject({ id: 'cli', ok: false });
    expect(result.checks[0].detail).toContain('not found');
    expect(result.checks[0].detail).toContain('codex-acp');
  });

  it('reports auth failure without a key and authenticates with api-key when one is set', async () => {
    const authErr = Object.assign(new Error('Authentication required'), { code: -32000 });
    const unauthClient = {
      initialize: vi.fn().mockResolvedValue({ agentInfo: { name: 'codex-acp' } }),
      newSession: vi.fn().mockRejectedValue(authErr),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const unauthRes = await runCodexConnectivityTest(null, {
      spawnClient: () => unauthClient,
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'auth', ok: false })])
    );

    const apiKeyClient = {
      initialize: vi.fn().mockResolvedValue({ agentInfo: { name: 'codex-acp' } }),
      authenticate: vi.fn().mockResolvedValue(undefined),
      newSession: vi
        .fn()
        .mockRejectedValueOnce(authErr)
        .mockResolvedValueOnce({
          sessionId: 'sess-auth',
          configOptions: [
            {
              id: 'model',
              type: 'select',
              options: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
            },
          ],
        }),
      closeSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const keyRes = await runCodexConnectivityTest(
      { api_key: 'sk-test' },
      { spawnClient: () => apiKeyClient }
    );
    expect(apiKeyClient.authenticate).toHaveBeenCalledWith('api-key');
    expect(keyRes.ok).toBe(true);
    expect(keyRes.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'auth', ok: true, detail: 'Using CODEX_API_KEY' }),
      ])
    );
  });
});
