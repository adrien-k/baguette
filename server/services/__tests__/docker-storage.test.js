import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dockerDiskUsage,
  dockerSystemPrune,
  invalidateDockerDiskUsageCache,
  parseDockerByteSize,
  parseDockerPruneReclaimed,
  parseDockerSystemDf,
} from '../docker-storage.js';

describe('parseDockerByteSize', () => {
  it('parses SI and binary units', () => {
    expect(parseDockerByteSize(12)).toBe(12);
    expect(parseDockerByteSize('0B')).toBe(0);
    expect(parseDockerByteSize('1.5GB')).toBe(1_500_000_000);
    expect(parseDockerByteSize('512MiB')).toBe(536_870_912);
    expect(parseDockerByteSize('12kB')).toBe(12_000);
  });
});

describe('parseDockerSystemDf', () => {
  it('reads a JSON array from docker system df --format json', () => {
    const parsed = parseDockerSystemDf(
      JSON.stringify([
        {
          Type: 'Images',
          TotalCount: 4,
          Active: 2,
          Size: '1.5GB',
          Reclaimable: '200MB (13%)',
        },
        {
          Type: 'Containers',
          TotalCount: '3',
          Active: '1',
          Size: '50MB',
          Reclaimable: '10MB (20%)',
        },
        { Type: 'Build Cache', Size: '1GB', Reclaimable: '1GB' },
      ])
    );
    expect(parsed.images).toEqual({
      size_bytes: 1_500_000_000,
      reclaimable_bytes: 200_000_000,
      total_count: 4,
      active_count: 2,
    });
    expect(parsed.containers).toEqual({
      size_bytes: 50_000_000,
      reclaimable_bytes: 10_000_000,
      total_count: 3,
      active_count: 1,
    });
  });

  it('reads NDJSON rows', () => {
    const parsed = parseDockerSystemDf(
      [
        '{"Type":"Images","Size":"2GB","Reclaimable":"0B","TotalCount":1,"Active":1}',
        '{"Type":"Containers","Size":"0B","Reclaimable":"0B","TotalCount":0,"Active":0}',
      ].join('\n')
    );
    expect(parsed.images.size_bytes).toBe(2_000_000_000);
    expect(parsed.containers.total_count).toBe(0);
  });
});

describe('dockerDiskUsage / dockerSystemPrune', () => {
  beforeEach(() => {
    invalidateDockerDiskUsageCache();
  });

  it('returns parsed usage when docker df succeeds', async () => {
    const run = vi.fn(async () => ({
      stdout: JSON.stringify([
        { Type: 'Images', Size: '1GB', Reclaimable: '0B', TotalCount: 1, Active: 1 },
        { Type: 'Containers', Size: '2MB', Reclaimable: '1MB', TotalCount: 2, Active: 1 },
      ]),
      stderr: '',
    }));
    await expect(dockerDiskUsage(run)).resolves.toEqual({
      available: true,
      images: {
        size_bytes: 1_000_000_000,
        reclaimable_bytes: 0,
        total_count: 1,
        active_count: 1,
      },
      containers: {
        size_bytes: 2_000_000,
        reclaimable_bytes: 1_000_000,
        total_count: 2,
        active_count: 1,
      },
    });
    expect(run).toHaveBeenCalledWith(['system', 'df', '--format', '{{json .}}'], {
      timeout: 120_000,
    });
  });

  it('caches a successful df for the TTL and forceRefresh bypasses it', async () => {
    const run = vi.fn(async () => ({
      stdout: JSON.stringify([
        { Type: 'Images', Size: '1GB', Reclaimable: '0B', TotalCount: 1, Active: 1 },
      ]),
      stderr: '',
    }));
    const first = await dockerDiskUsage(run);
    await expect(dockerDiskUsage(run)).resolves.toEqual(first);
    expect(run).toHaveBeenCalledTimes(1);
    await dockerDiskUsage(run, { forceRefresh: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not cache failures, so a transient timeout retries next call', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('docker system timed out after 120000ms'))
      .mockResolvedValue({
        stdout: JSON.stringify([
          { Type: 'Images', Size: '1GB', Reclaimable: '0B', TotalCount: 1, Active: 1 },
        ]),
        stderr: '',
      });
    await expect(dockerDiskUsage(run)).resolves.toEqual({
      available: false,
      error: 'docker system timed out after 120000ms',
    });
    await expect(dockerDiskUsage(run)).resolves.toMatchObject({ available: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent calls onto a single docker df', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const run = vi.fn(async () => {
      await gate;
      return {
        stdout: JSON.stringify([
          { Type: 'Images', Size: '1GB', Reclaimable: '0B', TotalCount: 1, Active: 1 },
        ]),
        stderr: '',
      };
    });
    const pending = [dockerDiskUsage(run), dockerDiskUsage(run), dockerDiskUsage(run)];
    release();
    const results = await Promise.all(pending);
    expect(run).toHaveBeenCalledTimes(1);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it('returns available false when docker is missing', async () => {
    const run = vi.fn(async () => {
      throw new Error('docker: command not found');
    });
    await expect(dockerDiskUsage(run)).resolves.toEqual({
      available: false,
      error: 'docker: command not found',
    });
  });

  it('a pre-prune df neither repopulates the cache nor is joined after prune', async () => {
    let releaseA;
    let releaseB;
    const gateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise((resolve) => {
      releaseB = resolve;
    });
    const dfStdout = (size) =>
      JSON.stringify([{ Type: 'Images', Size: size, Reclaimable: '0B', TotalCount: 1, Active: 1 }]);
    const runA = vi.fn(async () => {
      await gateA;
      return { stdout: dfStdout('1GB'), stderr: '' };
    });
    const runB = vi.fn(async () => {
      await gateB;
      return { stdout: dfStdout('2GB'), stderr: '' };
    });
    // df starts, then a prune runs and invalidates while it is in flight.
    const flightA = dockerDiskUsage(runA);
    await dockerSystemPrune(
      vi.fn(async () => ({ stdout: 'Total reclaimed space: 0B\n', stderr: '' }))
    );
    // A post-prune caller must not join the stale flight.
    const flightB = dockerDiskUsage(runB);
    releaseB();
    await expect(flightB).resolves.toMatchObject({
      images: { size_bytes: 2_000_000_000 },
    });
    // The stale flight finishes last; its original caller still gets its
    // result, but it must not overwrite the post-prune cache entry.
    releaseA();
    await expect(flightA).resolves.toMatchObject({
      images: { size_bytes: 1_000_000_000 },
    });
    const runC = vi.fn(async () => ({ stdout: dfStdout('3GB'), stderr: '' }));
    await expect(dockerDiskUsage(runC)).resolves.toMatchObject({
      images: { size_bytes: 2_000_000_000 },
    });
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).toHaveBeenCalledTimes(1);
    expect(runC).not.toHaveBeenCalled();
  });

  it('parses prune reclaim output', async () => {
    expect(parseDockerPruneReclaimed('Total reclaimed space: 1.2GB\n')).toBe(1_200_000_000);
    const run = vi.fn(async () => ({
      stdout: 'Deleted Containers:\nabc\nTotal reclaimed space: 250MB\n',
      stderr: '',
    }));
    await expect(dockerSystemPrune(run)).resolves.toEqual({
      reclaimed_bytes: 250_000_000,
      stdout: 'Deleted Containers:\nabc\nTotal reclaimed space: 250MB\n',
      stderr: '',
    });
    expect(run).toHaveBeenCalledWith(['system', 'prune', '-f'], { timeout: 300_000 });
  });

  it('prune invalidates the cached df', async () => {
    const dfRun = vi.fn(async () => ({
      stdout: JSON.stringify([
        { Type: 'Images', Size: '1GB', Reclaimable: '0B', TotalCount: 1, Active: 1 },
      ]),
      stderr: '',
    }));
    await dockerDiskUsage(dfRun);
    await dockerDiskUsage(dfRun);
    expect(dfRun).toHaveBeenCalledTimes(1);
    await dockerSystemPrune(
      vi.fn(async () => ({ stdout: 'Total reclaimed space: 0B\n', stderr: '' }))
    );
    await dockerDiskUsage(dfRun);
    expect(dfRun).toHaveBeenCalledTimes(2);
  });
});
