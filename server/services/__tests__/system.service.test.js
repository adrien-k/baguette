/**
 * System Feathers service: prompt templates and host snapshots (snake_case).
 */
import { describe, it, expect, vi } from 'vitest';
import { feathers } from 'feathers';
import { NotAuthenticated } from 'feathers/errors';

vi.mock('../../db.js', () => {
  const agentCountChain = {
    join: () => agentCountChain,
    where: () => agentCountChain,
    whereNull: () => agentCountChain,
    whereIn: () => agentCountChain,
    whereNot: () => agentCountChain,
    count: () => ({
      first: async () => ({ count: 0 }),
    }),
  };
  return {
    default: (table) => {
      if (table === 'agents') return agentCountChain;
      return {
        where: () => ({
          where: () => ({
            sum: () => ({
              first: async () => ({ cost_usd: 0 }),
            }),
          }),
        }),
      };
    },
  };
});

import { registerSystemService } from '../feathers/system.service.js';

const params = { provider: 'rest', user: { id: 1 } };

function createApp() {
  const app = feathers();
  registerSystemService(app);
  return app;
}

describe('system service auth', () => {
  it('rejects external calls without a user', async () => {
    const app = createApp();
    await expect(app.service('system').systemInfo({}, { provider: 'rest' })).rejects.toBeInstanceOf(
      NotAuthenticated
    );
    await expect(
      app.service('system').systemInformation({}, { provider: 'rest' })
    ).rejects.toBeInstanceOf(NotAuthenticated);
    await expect(
      app.service('system').promptTemplates({}, { provider: 'rest' })
    ).rejects.toBeInstanceOf(NotAuthenticated);
  });
});

describe('system service methods', () => {
  it('promptTemplates returns the three built-in prompts', async () => {
    const result = await createApp().service('system').promptTemplates({}, params);
    expect(typeof result.session).toBe('string');
    expect(result.session.length).toBeGreaterThan(0);
    expect(typeof result.subagent).toBe('string');
    expect(result.subagent.length).toBeGreaterThan(0);
    expect(typeof result.review).toBe('string');
    expect(result.review.length).toBeGreaterThan(0);
  });

  it('systemInformation returns a snake_case navbar snapshot', async () => {
    const info = await createApp().service('system').systemInformation({}, params);
    expect(info.cpu.count).toBeGreaterThan(0);
    expect(info.load_avg).toBeInstanceOf(Array);
    expect(info.memory.total_bytes).toBeGreaterThan(0);
    expect(info.memory.used_bytes).toBeGreaterThanOrEqual(0);
    expect(info.memory.free_bytes).toBeUndefined();
    expect(info.disk.total_bytes).toBeGreaterThan(0);
    expect(info.disk.available_bytes).toBeLessThanOrEqual(info.disk.total_bytes);
    expect(info.usage).toEqual({ last_24h_cost_usd: 0 });
    expect(info.sessions).toEqual({ running_agents: 0, running_reviewers: 0 });
    expect(info.loadAvg).toBeUndefined();
    expect(info.hostname).toBeUndefined();
  });

  it('systemInfo returns a snake_case host snapshot', async () => {
    const info = await createApp().service('system').systemInfo({}, params);
    expect(info.hostname).toBeTypeOf('string');
    expect(info.cpu.count).toBeGreaterThan(0);
    expect(info.cpu.speed_mhz === null || typeof info.cpu.speed_mhz === 'number').toBe(true);
    expect(info.load_avg).toBeInstanceOf(Array);
    expect(info.memory.total_bytes).toBeGreaterThan(0);
    expect(info.memory.used_bytes).toBeGreaterThanOrEqual(0);
    expect(info.memory.free_bytes).toBeGreaterThanOrEqual(0);
    expect(info.disk.total_bytes).toBeGreaterThan(0);
    expect(info.disk.free_bytes).toBeGreaterThanOrEqual(0);
    expect(info.disk.available_bytes).toBeLessThanOrEqual(info.disk.total_bytes);
    expect(typeof info.uptime_seconds).toBe('number');
    expect(info.git_sha === null || typeof info.git_sha === 'string').toBe(true);
    expect(info.container_uptime_seconds === null || info.container_uptime_seconds >= 0).toBe(true);
    expect(info.uptimeSeconds).toBeUndefined();
    expect(info.gitSha).toBeUndefined();
    expect(info.loadAvg).toBeUndefined();
    expect(info.memory.totalBytes).toBeUndefined();
  });
});
