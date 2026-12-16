import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db.js', () => {
  const agentCountChain = {
    join: () => agentCountChain,
    where: () => agentCountChain,
    whereNull: () => agentCountChain,
    whereIn: () => agentCountChain,
    whereNot: () => agentCountChain,
    count: () => ({
      first: async () => ({ count: 2 }),
    }),
  };
  return {
    default: (table) => {
      if (table === 'agents') {
        return agentCountChain;
      }
      return {
        where: () => ({
          where: () => ({
            sum: () => ({
              first: async () => ({ cost_usd: 1.25 }),
            }),
          }),
        }),
      };
    },
  };
});

import { getNavbarSystemInformation, getSystemInfo } from '../system-information.js';

describe('getSystemInfo', () => {
  it('returns host, deployment, and disk stats', async () => {
    const info = await getSystemInfo();

    expect(info.hostname).toBeTypeOf('string');
    expect(info.cpu.count).toBeGreaterThan(0);
    expect(info.cpu.model).toBeTypeOf('string');
    expect(info.memory.total_bytes).toBeGreaterThan(0);
    expect(info.memory.used_bytes).toBeGreaterThanOrEqual(0);
    expect(info.memory.free_bytes).toBeGreaterThanOrEqual(0);
    expect(info.disk.path).toBeTypeOf('string');
    expect(info.disk.total_bytes).toBeGreaterThan(0);
    expect(info.disk.available_bytes).toBeLessThanOrEqual(info.disk.total_bytes);
    expect(info.git_sha === null || typeof info.git_sha === 'string').toBe(true);
    expect(info.container_uptime_seconds === null || info.container_uptime_seconds >= 0).toBe(true);
  });
});

describe('getNavbarSystemInformation', () => {
  it('returns a slim resource snapshot without deployment fields', async () => {
    const info = await getNavbarSystemInformation(1);

    expect(info.cpu.count).toBeGreaterThan(0);
    expect(info.cpu.model).toBeUndefined();
    expect(info.load_avg).toBeInstanceOf(Array);
    expect(info.memory.total_bytes).toBeGreaterThan(0);
    expect(info.memory.used_bytes).toBeGreaterThanOrEqual(0);
    expect(info.memory.free_bytes).toBeUndefined();
    expect(info.disk.total_bytes).toBeGreaterThan(0);
    expect(info.disk.path).toBeUndefined();
    expect(info.usage.last_24h_cost_usd).toBe(1.25);
    expect(info.sessions.running_agents).toBe(2);
    expect(info.sessions.running_reviewers).toBe(2);
    expect(info.git_sha).toBeUndefined();
    expect(info.hostname).toBeUndefined();
  });
});
