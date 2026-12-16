import { describe, expect, it, vi } from 'vitest';
import { probePiProviderModelCatalog } from '../pi-provider-model-probe.js';

const OPENCODE_GO_MODELS = [
  {
    id: 'glm-5.3-flash',
    provider: 'opencode-go',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'opencode-go',
    api: 'anthropic-messages',
    baseUrl: 'https://opencode.ai/inference/go/anthropic',
  },
];

describe('probePiProviderModelCatalog', () => {
  it('probes OpenCode Go via a model baseUrl and session header', async () => {
    const fetchImpl = vi.fn(async (url, init) => {
      expect(String(url)).toBe('https://opencode.ai/inference/go/openai/v1/models');
      expect(init.headers.Authorization).toBe('Bearer oc-key');
      expect(init.headers['x-opencode-session']).toMatch(/^baguette-probe-/);
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'glm-5.3-flash' }, { id: 'glm-5.3' }] }),
      };
    });

    const result = await probePiProviderModelCatalog({
      apiKey: 'oc-key',
      envVar: 'OPENCODE_GO_API_KEY',
      providerId: 'opencode-go',
      runtime: {
        getProvider: () => ({ id: 'opencode-go' }),
        getModels: () => OPENCODE_GO_MODELS,
      },
      fetchImpl,
    });

    expect(result.modelCount).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fails when the provider has no baseUrl and no catalog models', async () => {
    await expect(
      probePiProviderModelCatalog({
        apiKey: 'oc-key',
        envVar: 'OPENCODE_GO_API_KEY',
        providerId: 'opencode-go',
        runtime: {
          getProvider: () => ({ id: 'opencode-go' }),
          getModels: () => [],
          getAvailableSnapshot: () => [],
        },
        fetchImpl: vi.fn(),
      })
    ).rejects.toThrow(/Cannot verify credentials for provider "opencode-go"/);
  });
});
