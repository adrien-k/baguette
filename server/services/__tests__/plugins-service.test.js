import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { parsePluginInput, copyDir, downloadPlugin } from '../plugins-service.js';

describe('parsePluginInput', () => {
  it('parses repo-root URL (no path after branch)', () => {
    expect(parsePluginInput('https://github.com/obra/superpowers/tree/main')).toEqual({
      owner: 'obra',
      repo: 'superpowers',
      branch: 'main',
      pluginPath: '.',
    });
  });

  it('parses repo-root URL with trailing slash', () => {
    expect(parsePluginInput('https://github.com/obra/superpowers/tree/main/')).toEqual({
      owner: 'obra',
      repo: 'superpowers',
      branch: 'main',
      pluginPath: '.',
    });
  });

  it('parses nested plugin path', () => {
    expect(parsePluginInput('https://github.com/owner/repo/tree/main/plugins/foo')).toEqual({
      owner: 'owner',
      repo: 'repo',
      branch: 'main',
      pluginPath: 'plugins/foo',
    });
  });

  it('parses plain repo URL (no /tree/branch), defaults to main', () => {
    expect(parsePluginInput('https://github.com/forrestchang/andrej-karpathy-skills')).toEqual({
      owner: 'forrestchang',
      repo: 'andrej-karpathy-skills',
      branch: 'main',
      pluginPath: '.',
    });
  });

  it('parses plain repo URL with trailing slash', () => {
    expect(parsePluginInput('https://github.com/forrestchang/andrej-karpathy-skills/')).toEqual({
      owner: 'forrestchang',
      repo: 'andrej-karpathy-skills',
      branch: 'main',
      pluginPath: '.',
    });
  });

  it('rejects non-GitHub tree URLs', () => {
    expect(() => parsePluginInput('https://gitlab.com/a/b/tree/main')).toThrow(
      /Invalid plugin URL/
    );
  });
});

describe('copyDir & plugin path containment', () => {
  const tempDirs = [];

  async function makeTempDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugins-service-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('copies regular directories and files', async () => {
    const root = await makeTempDir();
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    await fs.mkdir(path.join(src, '.claude-plugin'), { recursive: true });
    await fs.writeFile(path.join(src, '.claude-plugin', 'plugin.json'), '{"name":"ok"}');
    await fs.writeFile(path.join(src, 'README.md'), 'hello');

    await copyDir(src, dest);

    expect(await fs.readFile(path.join(dest, '.claude-plugin', 'plugin.json'), 'utf8')).toBe(
      '{"name":"ok"}'
    );
    expect(await fs.readFile(path.join(dest, 'README.md'), 'utf8')).toBe('hello');
  });

  it('rejects a plugin directory containing a symlink to an external file without copying it', async () => {
    const root = await makeTempDir();
    const externalSecret = path.join(root, 'secret.txt');
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    await fs.writeFile(externalSecret, 'TOP_SECRET');
    await fs.mkdir(src, { recursive: true });
    await fs.symlink(externalSecret, path.join(src, 'leaked.txt'));

    await expect(copyDir(src, dest)).rejects.toThrow(/unsupported symbolic link/);
    await expect(fs.stat(path.join(dest, 'leaked.txt'))).rejects.toThrow();
  });

  it('rejects a plugin directory containing a symlink to an external directory', async () => {
    const root = await makeTempDir();
    const externalDir = path.join(root, 'external-dir');
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    await fs.mkdir(externalDir, { recursive: true });
    await fs.writeFile(path.join(externalDir, 'key.pem'), 'PRIVATE');
    await fs.mkdir(src, { recursive: true });
    await fs.symlink(externalDir, path.join(src, 'linked-dir'));

    await expect(copyDir(src, dest)).rejects.toThrow(/unsupported symbolic link/);
    await expect(fs.stat(path.join(dest, 'linked-dir'))).rejects.toThrow();
  });

  it('rejects destination paths escaping allowedRoot', async () => {
    const root = await makeTempDir();
    const src = path.join(root, 'src');
    const allowedRoot = path.join(root, 'plugins');
    const escapedDest = path.join(root, 'outside');
    await fs.mkdir(src, { recursive: true });

    await expect(copyDir(src, escapedDest, allowedRoot)).rejects.toThrow(/escapes/);
  });

  it('downloadPlugin rejects path traversal escaping plugins directory or clone directory', async () => {
    await expect(downloadPlugin('owner', 'repo', 'main', '../../../etc')).rejects.toThrow(
      /escapes/
    );
    await expect(downloadPlugin('owner', 'repo', 'main', '../../escape')).rejects.toThrow(
      /escapes/
    );
  });
});
