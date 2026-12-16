import { mkdir, mkdtemp, realpath, symlink, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveHomeCachePath,
  scanHomeCaches,
  wipeAllHomeCaches,
  wipeHomeCache,
} from '../home-caches.js';

let home;
let outside;

async function write(filePath, contents) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents);
}

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'baguette-homecache-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'baguette-outside-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('resolveHomeCachePath', () => {
  it('rejects absolute paths, parent traversal, and the home root', () => {
    expect(() => resolveHomeCachePath(home, '/etc/passwd')).toThrow(/relative/);
    expect(() => resolveHomeCachePath(home, '../outside')).toThrow(/outside the home/);
    expect(() => resolveHomeCachePath(home, '.')).toThrow(/outside the home/);
    expect(resolveHomeCachePath(home, '.npm')).toBe(path.join(home, '.npm'));
  });
});

describe('scanHomeCaches / wipeHomeCache', () => {
  it('reports present caches and wipes only catalog paths', async () => {
    await write(path.join(home, '.npm', 'index.json'), 'pkgs');
    await write(path.join(home, '.cargo', 'registry', 'src', 'foo.crate'), 'crate');
    await write(path.join(home, '.cargo', 'bin', 'rg'), 'keep-bin');
    await write(path.join(home, '.ssh', 'id_ed25519'), 'secret');
    await write(path.join(home, '.local', 'share', 'mise', 'installs', 'node', 'bin'), 'node');
    await write(path.join(home, '.local', 'share', 'mise', 'shims', 'node'), 'shim');

    const scan = await scanHomeCaches({ home });
    expect(scan.caches.map((row) => row.id).sort()).toEqual(['cargo', 'mise', 'npm']);
    expect(scan.caches.find((row) => row.id === 'npm').size_bytes).toBeGreaterThan(0);

    const wiped = await wipeHomeCache({ id: 'npm', home });
    expect(wiped.deleted_count).toBe(1);
    expect(await exists(path.join(home, '.npm'))).toBe(false);
    expect(await exists(path.join(home, '.cargo', 'bin', 'rg'))).toBe(true);
    expect(await exists(path.join(home, '.ssh', 'id_ed25519'))).toBe(true);

    await wipeHomeCache({ id: 'mise', home });
    expect(await exists(path.join(home, '.local', 'share', 'mise', 'installs'))).toBe(false);
    expect(await exists(path.join(home, '.local', 'share', 'mise', 'shims', 'node'))).toBe(true);

    await wipeHomeCache({ id: 'cargo', home });
    expect(await exists(path.join(home, '.cargo', 'registry'))).toBe(false);
    expect(await exists(path.join(home, '.cargo', 'bin', 'rg'))).toBe(true);
  });

  it('refuses to follow a symlink out of home', async () => {
    await write(path.join(outside, 'loot'), 'nope');
    await symlink(outside, path.join(home, '.npm'));
    await expect(wipeHomeCache({ id: 'npm', home })).rejects.toThrow(/outside the home/);
    expect(await exists(path.join(outside, 'loot'))).toBe(true);
  });

  it('refuses paths inside the data directory', async () => {
    const dataDir = path.join(home, '.baguette');
    await write(path.join(dataDir, 'baguette.sqlite3'), 'db');
    await symlink(await realpath(dataDir), path.join(home, '.npm'));
    await expect(wipeHomeCache({ id: 'npm', home, dataDir })).rejects.toThrow(/data directory/);
    expect(await exists(path.join(dataDir, 'baguette.sqlite3'))).toBe(true);
  });

  it('wipes every present catalog cache', async () => {
    await write(path.join(home, '.cache', 'pip', 'http'), 'wheel');
    await write(path.join(home, '.cache', 'uv', 'archive'), 'uv');
    const result = await wipeAllHomeCaches({ home });
    expect(result.deleted_count).toBeGreaterThan(0);
    expect(await exists(path.join(home, '.cache', 'pip'))).toBe(false);
    expect(await exists(path.join(home, '.cache', 'uv'))).toBe(false);
  });
});
