import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseDockerPortMapping,
  parseDockerTaskPorts,
  parseDockerDuration,
  normalizeDockerContainer,
  normalizeDockerCommand,
  normalizeDockerRunOptions,
  normalizeDockerBuild,
  resolveDockerBuildPaths,
  sessionVolumeName,
  dockerContainerName,
  dockerBuildImageTag,
  sessionBuiltImageRepositoryPrefix,
  isSessionBuiltImageRepository,
  waitForContainerHealth,
} from '../docker-session.js';

describe('docker-session helpers', () => {
  const origAllowPrivileged = process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG;

  afterEach(() => {
    if (origAllowPrivileged === undefined) {
      delete process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG;
    } else {
      process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG = origAllowPrivileged;
    }
  });

  it('sessionVolumeName includes short id', () => {
    expect(sessionVolumeName('a3de4')).toBe('baguette_session_a3de4');
  });

  it('parseDockerTaskPorts rejects bare port labels', () => {
    expect(() => parseDockerTaskPorts(['PG_PORT'])).toThrow(/Invalid docker task port/);
  });

  it('parseDockerPortMapping', () => {
    expect(parseDockerPortMapping('5432:PG_PORT')).toEqual({
      containerPort: 5432,
      hostEnv: 'PG_PORT',
    });
  });

  it('parseDockerDuration', () => {
    expect(parseDockerDuration('5s')).toBe(5000);
    expect(parseDockerDuration('500ms')).toBe(500);
  });

  it('normalizeDockerCommand accepts argv list or shell string', () => {
    expect(normalizeDockerCommand(['redis-server', '--save', '60'])).toEqual([
      'redis-server',
      '--save',
      '60',
    ]);
    expect(normalizeDockerCommand('redis-server --save 60')).toEqual([
      'sh',
      '-c',
      'redis-server --save 60',
    ]);
    expect(normalizeDockerCommand('  ')).toBeNull();
  });

  it('normalizeDockerContainer parses command', () => {
    const c = normalizeDockerContainer({
      image: 'redis:7',
      command: ['redis-server', '--appendonly', 'yes'],
    });
    expect(c.command).toEqual(['redis-server', '--appendonly', 'yes']);
  });

  it('normalizeDockerRunOptions maps volumes, security_opt, and cap_add when opted in', () => {
    process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG = 'true';
    expect(
      normalizeDockerRunOptions({
        volumes: ['/host:/mnt:ro', 'named-vol:/data'],
        security_opt: ['seccomp=unconfined'],
        cap_add: 'SYS_PTRACE',
      })
    ).toEqual([
      '-v',
      '/host:/mnt:ro',
      '-v',
      'named-vol:/data',
      '--security-opt',
      'seccomp=unconfined',
      '--cap-add',
      'SYS_PTRACE',
    ]);
  });

  it('normalizeDockerContainer accepts safe kebab-case run option keys', () => {
    const c = normalizeDockerContainer({
      image: 'redis:7',
      'shm-size': '1gb',
      'env-file': '/path/to/extra.env',
    });
    expect(c.runOptions).toEqual(['--shm-size', '1gb', '--env-file', '/path/to/extra.env']);
  });

  it('normalizeDockerContainer accepts privileged kebab-case run option keys when opted in', () => {
    process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG = 'true';
    const c = normalizeDockerContainer({
      image: 'redis:7',
      'cap-add': 'SYS_PTRACE',
      'security-opt': ['seccomp=unconfined'],
    });
    expect(c.runOptions).toEqual([
      '--cap-add',
      'SYS_PTRACE',
      '--security-opt',
      'seccomp=unconfined',
    ]);
  });

  it('normalizeDockerRunOptions supports boolean flags when opted in', () => {
    process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG = 'true';
    expect(normalizeDockerRunOptions({ privileged: true })).toEqual(['--privileged']);
  });

  it('normalizeDockerRunOptions blocks high-risk privileged options by default', () => {
    delete process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG;
    expect(() => normalizeDockerContainer({ image: 'redis:7', privileged: true })).toThrow(
      /privileged.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
    );
    expect(() => normalizeDockerContainer({ image: 'redis:7', cap_add: ['SYS_ADMIN'] })).toThrow(
      /cap_add.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
    );
    expect(() =>
      normalizeDockerContainer({ image: 'redis:7', security_opt: ['seccomp=unconfined'] })
    ).toThrow(/security_opt.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/);
    expect(() => normalizeDockerContainer({ image: 'redis:7', volumes: ['/:/host'] })).toThrow(
      /volumes.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
    );
    expect(() =>
      normalizeDockerContainer({ image: 'redis:7', mount: 'type=bind,src=/,dst=/host' })
    ).toThrow(/mount.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/);
    expect(() => normalizeDockerContainer({ image: 'redis:7', devices: ['/dev/kvm'] })).toThrow(
      /devices.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
    );
    expect(() => normalizeDockerContainer({ image: 'redis:7', pid: 'host' })).toThrow(
      /pid.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
    );
    expect(() => normalizeDockerRunOptions({ network: 'host' })).toThrow(/managed by Baguette/);
  });

  it('normalizeDockerRunOptions blocks root user by default but allows non-root user', () => {
    delete process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG;
    for (const rootUser of ['0', 0, 'root', '0:0', '0:1000', 'root:root']) {
      expect(() => normalizeDockerContainer({ image: 'redis:7', user: rootUser })).toThrow(
        /user.*ALLOW_PRIVILEGED_DOCKER_CONFIG=true/
      );
    }
    expect(normalizeDockerContainer({ image: 'redis:7', user: '1000:1000' }).runOptions).toEqual([
      '--user',
      '1000:1000',
    ]);
  });

  it('normalizeDockerContainer allows privileged options when ALLOW_PRIVILEGED_DOCKER_CONFIG=true', () => {
    process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG = 'true';
    const c = normalizeDockerContainer({
      image: 'redis:7',
      privileged: true,
      cap_add: ['SYS_ADMIN'],
      security_opt: ['seccomp=unconfined'],
      volumes: ['/:/host'],
      mount: 'type=bind,src=/,dst=/host',
      devices: ['/dev/kvm'],
      pid: 'host',
      user: '0',
    });
    expect(c.runOptions).toEqual([
      '--privileged',
      '--cap-add',
      'SYS_ADMIN',
      '--security-opt',
      'seccomp=unconfined',
      '-v',
      '/:/host',
      '--mount',
      'type=bind,src=/,dst=/host',
      '--device',
      '/dev/kvm',
      '--pid',
      'host',
      '--user',
      '0',
    ]);
  });

  it('normalizeDockerContainer allows privileged: false without opt-in', () => {
    delete process.env.ALLOW_PRIVILEGED_DOCKER_CONFIG;
    const c = normalizeDockerContainer({
      image: 'redis:7',
      privileged: false,
      memory: '512m',
    });
    expect(c.runOptions).toEqual(['--memory', '512m']);
  });

  it('normalizeDockerRunOptions maps shm_size', () => {
    expect(normalizeDockerRunOptions({ shm_size: '2gb' })).toEqual(['--shm-size', '2gb']);
  });

  it('normalizeDockerRunOptions maps memory', () => {
    expect(normalizeDockerRunOptions({ memory: '512m' })).toEqual(['--memory', '512m']);
  });

  it('normalizeDockerRunOptions rejects Baguette-managed flags', () => {
    expect(() => normalizeDockerRunOptions({ network: 'host' })).toThrow(/managed by Baguette/);
  });

  it('normalizeDockerContainer parses extra run flags on container', () => {
    const c = normalizeDockerContainer({
      image: 'redis:7',
      env_file: '/path/to/extra.env',
      user: '1000:1000',
    });
    expect(c.runOptions).toEqual(['--env-file', '/path/to/extra.env', '--user', '1000:1000']);
  });

  it('normalizeDockerContainer parses shm_size and memory on container', () => {
    const c = normalizeDockerContainer({
      image: 'postgres:16',
      shm_size: '1gb',
      memory: '4g',
    });
    expect(c.runOptions).toEqual(['--shm-size', '1gb', '--memory', '4g']);
  });

  it('normalizeDockerContainer rejects nested options', () => {
    expect(() =>
      normalizeDockerContainer({
        image: 'redis:7',
        options: { 'cap-add': 'SYS_PTRACE' },
      })
    ).toThrow(/container\.options is not supported/);
  });

  it('normalizeDockerContainer rejects disallowed run flags', () => {
    expect(() =>
      normalizeDockerContainer({
        image: 'redis:7',
        tmpfs: '/run',
      })
    ).toThrow(/Unknown container field/);
  });

  it('normalizeDockerContainer rejects unknown container fields', () => {
    expect(() =>
      normalizeDockerContainer({
        image: 'redis:7',
        foo: 'bar',
      })
    ).toThrow(/Unknown container field/);
  });

  it('normalizeDockerContainer parses healthcheck', () => {
    const c = normalizeDockerContainer({
      image: 'postgres:16',
      persist: ['/data'],
      healthcheck: {
        test: ['CMD-SHELL', 'pg_isready'],
        interval: '5s',
        timeout: '3s',
        retries: 3,
      },
    });
    expect(c.image).toBe('postgres:16');
    expect(c.build).toBeNull();
    expect(c.healthcheck.test).toBe('pg_isready');
    expect(c.healthcheck.retries).toBe(3);
  });

  it('normalizeDockerContainer accepts build instead of image', () => {
    const c = normalizeDockerContainer({
      build: {
        context: '.',
        dockerfile: 'Dockerfile.dev',
        args: { NODE_ENV: 'development' },
        target: 'runtime',
      },
    });
    expect(c.image).toBeNull();
    expect(c.build).toEqual({
      context: '.',
      dockerfile: 'Dockerfile.dev',
      args: { NODE_ENV: 'development' },
      target: 'runtime',
    });
  });

  it('normalizeDockerBuild accepts string context', () => {
    expect(normalizeDockerBuild('./docker')).toEqual({
      context: './docker',
      dockerfile: null,
      args: {},
      target: null,
    });
  });

  it('resolveDockerBuildPaths resolves relative paths from worktree', () => {
    const build = normalizeDockerBuild({ context: 'docker', dockerfile: 'app/Dockerfile' });
    const { context, dockerfile } = resolveDockerBuildPaths(build, '/repo/worktree');
    expect(context).toBe('/repo/worktree/docker');
    expect(dockerfile).toBe('/repo/worktree/docker/app/Dockerfile');
  });

  it('dockerBuildImageTag matches container name', () => {
    expect(dockerBuildImageTag('abcd', 'postgres')).toBe(dockerContainerName('abcd', 'postgres'));
  });

  it('isSessionBuiltImageRepository matches default session build tags only', () => {
    expect(sessionBuiltImageRepositoryPrefix('a3de4')).toBe('baguette_a3de4_');
    expect(isSessionBuiltImageRepository('baguette_a3de4_api', 'a3de4')).toBe(true);
    expect(isSessionBuiltImageRepository('postgres', 'a3de4')).toBe(false);
    expect(isSessionBuiltImageRepository('myapp', 'a3de4')).toBe(false);
  });

  it('normalizeDockerContainer requires image or build', () => {
    expect(() => normalizeDockerContainer({ persist: ['/data'] })).toThrow(
      /image or container.build/
    );
  });

  it('dockerContainerName sanitizes task keys', () => {
    expect(dockerContainerName('abcd', 'baguette:init')).toMatch(/^baguette_abcd_/);
  });
});

describe('waitForContainerHealth', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps polling while the container record is missing (foreground docker run race)', async () => {
    vi.useFakeTimers();
    const inspectHealth = vi
      .fn()
      .mockResolvedValueOnce('starting')
      .mockResolvedValueOnce('starting')
      .mockResolvedValue('healthy');
    const inspectState = vi.fn().mockResolvedValue('missing');

    const ready = waitForContainerHealth('baguette_abcd_redis', {
      timeoutMs: 10_000,
      pollMs: 100,
      inspectHealth,
      inspectState,
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(ready).resolves.toBeUndefined();
    expect(inspectHealth).toHaveBeenCalledTimes(3);
  });

  it('fails when the container process has exited', async () => {
    const inspectHealth = vi.fn().mockResolvedValue('starting');
    const inspectState = vi.fn().mockResolvedValue('exited');

    await expect(
      waitForContainerHealth('baguette_abcd_redis', {
        timeoutMs: 5_000,
        pollMs: 100,
        inspectHealth,
        inspectState,
      })
    ).rejects.toThrow(/exited before becoming healthy/);
  });
});
