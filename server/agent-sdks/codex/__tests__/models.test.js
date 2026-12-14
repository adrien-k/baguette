import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearCodexModelsCache, listCodexModels, mapCodexSessionModels } from '../models.js';

describe('codex models', () => {
  beforeEach(async () => {
    await clearCodexModelsCache({ api_key: 'k1' });
  });

  it('mapCodexSessionModels builds reasoning-effort variants and marks the current default', () => {
    const models = mapCodexSessionModels({
      sessionId: 'sess-1',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          options: [
            { value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', description: 'Coding model' },
            { value: 'gpt-5.1-codex-mini', name: 'GPT-5.1 Codex Mini' },
          ],
        },
        {
          id: 'reasoning_effort',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    });

    expect(models).toEqual([
      {
        id: 'gpt-5.3-codex',
        display_name: 'GPT-5.3 Codex',
        description: 'Coding model',
        variants: [
          {
            display_name: 'Low',
            description: null,
            is_default: false,
            params: [{ id: 'reasoning_effort', value: 'low' }],
          },
          {
            display_name: 'Medium',
            description: null,
            is_default: false,
            params: [{ id: 'reasoning_effort', value: 'medium' }],
          },
          {
            display_name: 'High',
            description: null,
            is_default: true,
            params: [{ id: 'reasoning_effort', value: 'high' }],
          },
        ],
      },
      {
        id: 'gpt-5.1-codex-mini',
        display_name: 'GPT-5.1 Codex Mini',
        description: null,
        variants: [
          {
            display_name: 'Low',
            description: null,
            is_default: false,
            params: [{ id: 'reasoning_effort', value: 'low' }],
          },
          {
            display_name: 'Medium',
            description: null,
            is_default: false,
            params: [{ id: 'reasoning_effort', value: 'medium' }],
          },
          {
            display_name: 'High',
            description: null,
            is_default: true,
            params: [{ id: 'reasoning_effort', value: 'high' }],
          },
        ],
      },
    ]);
  });

  it('mapCodexSessionModels falls back to availableModels when config options are absent', () => {
    const models = mapCodexSessionModels({
      models: {
        availableModels: [{ modelId: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
      },
    });
    expect(models).toEqual([
      {
        id: 'gpt-5.3-codex',
        display_name: 'GPT-5.3 Codex',
        description: null,
        variants: null,
      },
    ]);
  });

  it('listCodexModels caches the catalog and supports refresh', async () => {
    const newSession = vi.fn().mockResolvedValue({
      sessionId: 'ephemeral-1',
      configOptions: [
        {
          id: 'model',
          type: 'select',
          options: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
        },
      ],
    });
    const fakeClient = {
      initialize: vi.fn().mockResolvedValue({}),
      authenticate: vi.fn().mockResolvedValue(undefined),
      newSession,
      closeSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const spawnClient = vi.fn(() => fakeClient);

    const first = await listCodexModels({ api_key: 'k1' }, { spawnClient });
    const second = await listCodexModels({ api_key: 'k1' }, { spawnClient });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(spawnClient).toHaveBeenCalledTimes(1);

    await listCodexModels({ api_key: 'k1' }, { refresh: true, spawnClient });
    expect(spawnClient).toHaveBeenCalledTimes(2);
    expect(fakeClient.closeSession).toHaveBeenCalledWith('ephemeral-1');
    expect(fakeClient.close).toHaveBeenCalledTimes(2);
  });

  it('returns [] without caching when unauthenticated on non-refresh, and throws on refresh', async () => {
    await clearCodexModelsCache({});
    const authErr = Object.assign(new Error('Authentication required'), { code: -32000 });
    const newSession = vi
      .fn()
      .mockRejectedValueOnce(authErr)
      .mockResolvedValueOnce({
        sessionId: 'ephemeral-2',
        configOptions: [
          {
            id: 'model',
            type: 'select',
            options: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
          },
        ],
      })
      .mockRejectedValueOnce(authErr);

    const fakeClient = {
      initialize: vi.fn().mockResolvedValue({}),
      authenticate: vi.fn().mockResolvedValue(undefined),
      newSession,
      closeSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const spawnClient = vi.fn(() => fakeClient);

    // Initial unauthenticated load returns [] and does not poison the cache.
    const initial = await listCodexModels({}, { spawnClient });
    expect(initial).toEqual([]);

    // After authentication succeeds, the next non-refresh load queries again.
    const afterAuth = await listCodexModels({}, { spawnClient });
    expect(afterAuth).toHaveLength(1);
    expect(afterAuth[0].id).toBe('gpt-5.3-codex');
    expect(spawnClient).toHaveBeenCalledTimes(2);

    // Explicit refresh surfaces auth errors instead of swallowing them.
    await expect(listCodexModels({}, { refresh: true, spawnClient })).rejects.toThrow(
      'Authentication required'
    );
    expect(fakeClient.close).toHaveBeenCalledTimes(3);
  });
});
