import { describe, expect, it } from 'vitest';
import {
  cpuLoadPercent,
  diskUsedPercent,
  formatBytes,
  memoryUsedPercent,
} from '../systemInfoMetrics.js';

describe('systemInfoMetrics', () => {
  it('formatBytes formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('memoryUsedPercent', () => {
    expect(memoryUsedPercent({ total_bytes: 100, used_bytes: 25 })).toBe(25);
    expect(memoryUsedPercent(null)).toBe(null);
  });

  it('diskUsedPercent', () => {
    expect(diskUsedPercent({ total_bytes: 200, available_bytes: 50 })).toBe(75);
  });

  it('cpuLoadPercent', () => {
    expect(cpuLoadPercent({ cpu: { count: 4 }, load_avg: [2, 1, 0.5] })).toBe(50);
  });
});
