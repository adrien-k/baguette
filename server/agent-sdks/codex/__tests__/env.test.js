import { describe, it, expect } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {
  buildCodexEnv,
  codexHomeForUser,
  codexSessionEnv,
  parseExtraEnvJson,
  resolveCodexAcpBinary,
} from '../env.js';

describe('codex env helpers', () => {
  it('parseExtraEnvJson handles objects, JSON strings, invalid JSON, and nullish values', () => {
    expect(parseExtraEnvJson(null)).toEqual({});
    expect(parseExtraEnvJson('')).toEqual({});
    expect(parseExtraEnvJson('not-json')).toEqual({});
    expect(parseExtraEnvJson(['a'])).toEqual({});
    expect(parseExtraEnvJson('{"FOO":"bar","NUM":42,"EMPTY":null}')).toEqual({
      FOO: 'bar',
      NUM: '42',
    });
    expect(parseExtraEnvJson({ '  CUSTOM  ': 'val' })).toEqual({ CUSTOM: 'val' });
  });

  it('resolveCodexAcpBinary prefers CODEX_ACP_BIN and falls back to the command name', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baguette-codex-bin-'));
    try {
      const goodBin = path.join(tmpDir, 'codex-acp');
      fs.writeFileSync(goodBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      const resolved = resolveCodexAcpBinary(
        { CODEX_ACP_BIN: goodBin },
        { env: { PATH: '' }, homedir: tmpDir }
      );
      expect(resolved).toBe(goodBin);

      const fallbackDir = path.join(tmpDir, '.local', 'bin');
      fs.mkdirSync(fallbackDir, { recursive: true });
      const homeBin = path.join(fallbackDir, 'codex-acp');
      fs.writeFileSync(homeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      const fromHome = resolveCodexAcpBinary({}, { env: { PATH: '' }, homedir: tmpDir });
      expect(fromHome).toBe(homeBin);

      const defaultFallback = resolveCodexAcpBinary(
        {},
        {
          env: { PATH: '' },
          homedir: path.join(tmpDir, 'missing-home'),
          fsImpl: {
            constants: fs.constants,
            accessSync() {
              throw new Error('ENOENT');
            },
            statSync() {
              throw new Error('ENOENT');
            },
          },
        }
      );
      expect(defaultFallback).toBe('codex-acp');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('buildCodexEnv sets CODEX_API_KEY, NO_BROWSER, and git identity', () => {
    const env = buildCodexEnv(
      {
        api_key: '  sk-secret  ',
        extra_env_json: JSON.stringify({ CODEX_PATH: '/custom/codex' }),
      },
      { id: 7, username: 'ada', email: 'ada@example.com' }
    );
    expect(env.CODEX_PATH).toBe('/custom/codex');
    expect(env.CODEX_API_KEY).toBe('sk-secret');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.NO_BROWSER).toBe('1');
    expect(env.CODEX_HOME).toBe(codexHomeForUser(7));
    expect(fs.existsSync(env.CODEX_HOME)).toBe(true);
    expect(env.GIT_AUTHOR_NAME).toBe('ada');
    expect(env.GIT_AUTHOR_EMAIL).toBe('ada@example.com');
  });

  it('codexHomeForUser resolves a per-user dir and rejects invalid ids', () => {
    expect(codexHomeForUser(42)).toMatch(/codex-homes[\\/]42$/);
    expect(codexHomeForUser('17')).toMatch(/codex-homes[\\/]17$/);
    expect(codexHomeForUser(null)).toBeNull();
    expect(codexHomeForUser(undefined)).toBeNull();
    expect(codexHomeForUser(0)).toBeNull();
    expect(codexHomeForUser('not-a-number')).toBeNull();
  });

  it('buildCodexEnv keeps the CLI default without a user and lets extra env override CODEX_HOME', () => {
    expect(buildCodexEnv({}).CODEX_HOME).toBeUndefined();
    const managed = buildCodexEnv({}, { id: 9 });
    expect(managed.CODEX_HOME).toBe(codexHomeForUser(9));
    expect(fs.existsSync(managed.CODEX_HOME)).toBe(true);

    const customHome = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'baguette-codex-home-')),
      'override'
    );
    try {
      const custom = buildCodexEnv(
        { extra_env_json: JSON.stringify({ CODEX_HOME: customHome }) },
        { id: 9 }
      );
      expect(custom.CODEX_HOME).toBe(customHome);
      expect(fs.existsSync(customHome)).toBe(true);
    } finally {
      fs.rmSync(path.dirname(customHome), { recursive: true, force: true });
    }
  });

  it('codexSessionEnv creates CODEX_HOME for agent session spawns', () => {
    const home = codexHomeForUser(3);
    if (fs.existsSync(home)) fs.rmSync(home, { recursive: true, force: true });
    const sessionEnv = codexSessionEnv(null, 3);
    expect(sessionEnv).toEqual({ CODEX_HOME: home });
    expect(fs.existsSync(home)).toBe(true);
  });

  it('buildCodexEnv strips host API keys and keeps an explicit NO_BROWSER override', () => {
    const prevCodex = process.env.CODEX_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    process.env.CODEX_API_KEY = 'host-codex';
    process.env.OPENAI_API_KEY = 'host-openai';
    try {
      const envFromHost = buildCodexEnv({ api_key: null, extra_env_json: null });
      expect(envFromHost.CODEX_API_KEY).toBeUndefined();
      expect(envFromHost.OPENAI_API_KEY).toBeUndefined();

      const envFromExtra = buildCodexEnv({
        api_key: null,
        extra_env_json: JSON.stringify({
          CODEX_API_KEY: 'extra-codex',
          OPENAI_API_KEY: 'extra-openai',
          NO_BROWSER: '0',
        }),
      });
      expect(envFromExtra.CODEX_API_KEY).toBeUndefined();
      expect(envFromExtra.OPENAI_API_KEY).toBeUndefined();
      expect(envFromExtra.NO_BROWSER).toBe('0');
    } finally {
      if (prevCodex === undefined) delete process.env.CODEX_API_KEY;
      else process.env.CODEX_API_KEY = prevCodex;
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
    }
  });
});
