/**
 * Unit tests for Baguette config helpers and loading.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  getScriptBlock,
  appendTaskArgs,
  getAvailableTasks,
  getAvailableCommands,
  getCustomChatRecipes,
  getSessionChatRecipes,
  resolveSessionChatRecipes,
  resolveConfigSessionBlock,
  resolveServicesConfig,
  interpolateString,
  interpolateBaguetteConfig,
  interpolateDockerContainer,
  interpolateConfigTaskPorts,
  assertNoTaskPlaceholders,
  assertTaskEnvReferencesValid,
  resolveTaskEnv,
  TaskEnvInterpolationError,
  interpolateDockerContainerTaskPorts,
  buildDockerTaskHostnames,
  buildDockerTaskImages,
  interpolateEnvTaskPorts,
  loadBaguetteConfig,
  clearBaguetteConfigCache,
  readBaguetteConfigRaw,
  CONFIG_FILENAME,
} from '../baguette-config.js';

describe('getScriptBlock', () => {
  it('keeps a multi-line block intact instead of joining lines with &&', () => {
    const block = 'pnpm install:all\npnpm run migrate';
    expect(getScriptBlock(block)).toBe('pnpm install:all\npnpm run migrate');
  });

  it('preserves indentation so shell control flow survives', () => {
    const block = 'if [ -f .env ]; then\n  echo found\nfi';
    expect(getScriptBlock(block)).toBe(block);
  });

  it('strips trailing whitespace left by the YAML block scalar', () => {
    expect(getScriptBlock('pnpm test\n\n')).toBe('pnpm test');
  });

  it('returns null for empty, blank or non-string input', () => {
    expect(getScriptBlock('')).toBeNull();
    expect(getScriptBlock('   \n  ')).toBeNull();
    expect(getScriptBlock(null)).toBeNull();
    expect(getScriptBlock(undefined)).toBeNull();
    expect(getScriptBlock(42)).toBeNull();
  });
});

describe('appendTaskArgs', () => {
  it('appends args to a single-line command', () => {
    expect(appendTaskArgs('vitest run', ['src/foo.test.js'])).toBe('vitest run src/foo.test.js');
  });

  it('appends args to the last command of a multi-line script, not after it', () => {
    expect(appendTaskArgs('export CI=1\nvitest run', ['-t', 'my test'])).toBe(
      'export CI=1\nvitest run -t my test'
    );
  });

  it('ignores trailing blank lines when finding the last command', () => {
    expect(appendTaskArgs('vitest run\n\n', ['--bail'])).toBe('vitest run --bail\n\n');
  });

  it('returns the script unchanged when there are no args', () => {
    expect(appendTaskArgs('npm test', [])).toBe('npm test');
    expect(appendTaskArgs('npm test', undefined)).toBe('npm test');
    expect(appendTaskArgs('npm test', ['  '])).toBe('npm test');
  });
});

describe('resolveConfigSessionBlock', () => {
  it('prefers top-level fields over nested session', () => {
    const block = resolveConfigSessionBlock({
      env: { FLAT: '1' },
      init: 'flat-init',
      tasks: { flat: { run: 'true' } },
      session: {
        env: { NESTED: '2' },
        init: 'nested-init',
        tasks: { nested: { run: 'false' } },
      },
    });
    expect(block.env).toEqual({ FLAT: '1' });
    expect(block.init).toBe('flat-init');
    expect(block.tasks.flat.run).toBe('true');
  });

  it('falls back to nested session when top-level is absent', () => {
    const block = resolveConfigSessionBlock({
      session: { init: 'nested-init', tasks: { t: { run: 'echo' } } },
    });
    expect(block.init).toBe('nested-init');
    expect(block.tasks.t.run).toBe('echo');
  });
});

describe('getAvailableTasks', () => {
  it('reads top-level init and tasks without session wrapper', () => {
    const tasks = getAvailableTasks({
      init: 'pnpm install',
      tasks: { test: { run: 'pnpm test' } },
    });
    expect(tasks['baguette:init'].run).toBe('pnpm install');
    expect(tasks.test.run).toBe('pnpm test');
  });

  it('exposes session.init as a multi-line baguette:init task', () => {
    const tasks = getAvailableTasks({
      session: { init: 'pnpm install:all\npnpm run migrate\n' },
    });
    expect(tasks['baguette:init'].run).toBe('pnpm install:all\npnpm run migrate');
  });

  it('keeps a multi-line task run block intact', () => {
    const tasks = getAvailableTasks({
      session: { tasks: { seed: { run: 'rm -f db.sqlite\npnpm run migrate\n' } } },
    });
    expect(tasks.seed.run).toBe('rm -f db.sqlite\npnpm run migrate');
  });

  it('skips tasks whose run block is blank', () => {
    const tasks = getAvailableTasks({ session: { tasks: { noop: { run: '  \n ' } } } });
    expect(tasks.noop).toBeUndefined();
  });

  it('preserves confirm: true on tasks', () => {
    const tasks = getAvailableTasks({
      session: {
        tasks: {
          'dev-data:persist': { run: './save.sh', confirm: true },
        },
      },
    });
    expect(tasks['dev-data:persist'].confirm).toBe(true);
  });

  it('preserves description on tasks', () => {
    const tasks = getAvailableTasks({
      session: {
        tasks: {
          seed: { run: 'pnpm seed', description: 'Load fixtures' },
        },
      },
    });
    expect(tasks.seed.description).toBe('Load fixtures');
  });

  it('preserves internal: true on tasks', () => {
    const tasks = getAvailableTasks({
      session: {
        tasks: {
          postgres: { type: 'docker', internal: true, container: { image: 'postgres:16' } },
          seed: { run: 'pnpm seed', internal: true },
        },
      },
    });
    expect(tasks.postgres.internal).toBe(true);
    expect(tasks.seed.internal).toBe(true);
  });

  it('interpolateEnvTaskPorts substitutes task port placeholders in env values', () => {
    const env = interpolateEnvTaskPorts(
      {
        DATABASE_URL: 'postgres://u:p@127.0.0.1:${{ baguette.tasks.postgres.PG_PORT }}/app',
      },
      { postgres: { PG_PORT: 55432 } }
    );
    expect(env.DATABASE_URL).toBe('postgres://u:p@127.0.0.1:55432/app');
  });

  it('includes docker tasks without ports', () => {
    const tasks = getAvailableTasks({
      session: {
        tasks: {
          postgres: {
            type: 'docker',
            env: { POSTGRES_USER: 'postgres' },
            container: {
              image: 'postgres:16',
              persist: ['/var/lib/postgresql/data'],
            },
          },
        },
      },
    });
    expect(tasks.postgres.type).toBe('docker');
    expect(tasks.postgres.ports).toBeUndefined();
    expect(tasks.postgres.env).toEqual({ POSTGRES_USER: 'postgres' });
  });

  it('assertNoTaskPlaceholders rejects session.env with task references', () => {
    expect(() =>
      assertNoTaskPlaceholders(
        { DB: 'postgres://${{ baguette.tasks.postgres.container_hostname }}:5432/app' },
        'session.env'
      )
    ).toThrow(TaskEnvInterpolationError);
  });

  it('assertTaskEnvReferencesValid rejects unknown task keys', () => {
    expect(() =>
      assertTaskEnvReferencesValid(
        { URL: '${{ baguette.tasks.missing.PORT }}' },
        new Set(['postgres'])
      )
    ).toThrow(/unknown task "missing"/);
  });

  it('assertTaskEnvReferencesValid rejects task refs not in depends-on', () => {
    expect(() =>
      assertTaskEnvReferencesValid(
        { URL: '${{ baguette.tasks.postgres.container_hostname }}' },
        new Set(['postgres', 'app']),
        ['postgres']
      )
    ).not.toThrow();
    expect(() =>
      assertTaskEnvReferencesValid(
        { URL: '${{ baguette.tasks.postgres.container_hostname }}' },
        new Set(['postgres', 'app']),
        []
      )
    ).toThrow(/depends-on/);
    expect(() =>
      assertTaskEnvReferencesValid(
        { URL: '${{ baguette.tasks.postgres.container_hostname }}' },
        new Set(['postgres', 'app']),
        ['other']
      )
    ).toThrow(/depends-on/);
  });

  it('resolveTaskEnv applies ports after depends-on', () => {
    const env = resolveTaskEnv(
      { TEST_URL: 'http://127.0.0.1:${{ baguette.tasks.dev.SERVER_PORT }}/' },
      {
        configTaskKeys: ['dev'],
        dependsOnKeys: ['dev'],
        portMap: { dev: { SERVER_PORT: 4321 } },
        interpolateOpts: { shortId: 'ab', secrets: {}, publicUri: '', servicesUriMap: {} },
      }
    );
    expect(env.TEST_URL).toBe('http://127.0.0.1:4321/');
  });

  it('resolveTaskEnv applies container_hostname from portMap after depends-on', () => {
    const env = resolveTaskEnv(
      {
        DATABASE_URL: 'postgres://u:p@${{ baguette.tasks.postgres.container_hostname }}:5432/app',
      },
      {
        configTaskKeys: ['postgres'],
        dependsOnKeys: ['postgres'],
        portMap: { postgres: { container_hostname: 'baguette_ab_postgres' } },
        interpolateOpts: {
          shortId: 'ab',
          secrets: {},
          publicUri: '',
          servicesUriMap: {},
          taskHostnames: {},
        },
      }
    );
    expect(env.DATABASE_URL).toBe('postgres://u:p@baguette_ab_postgres:5432/app');
  });

  it('resolveTaskEnv applies container_image from portMap after depends-on', () => {
    const env = resolveTaskEnv(
      { PG_IMAGE: '${{ baguette.tasks.postgres.container_image }}' },
      {
        configTaskKeys: ['postgres'],
        dependsOnKeys: ['postgres'],
        portMap: { postgres: { container_image: 'postgres:16' } },
        interpolateOpts: {
          shortId: 'ab',
          secrets: {},
          publicUri: '',
          servicesUriMap: {},
          taskHostnames: {},
        },
      }
    );
    expect(env.PG_IMAGE).toBe('postgres:16');
  });

  it('resolveTaskEnv fails when depends-on port is missing', () => {
    expect(() =>
      resolveTaskEnv(
        { TEST_URL: '${{ baguette.tasks.dev.SERVER_PORT }}' },
        {
          configTaskKeys: ['dev'],
          dependsOnKeys: ['dev'],
          portMap: {},
          interpolateOpts: { shortId: 'ab', secrets: {}, publicUri: '', servicesUriMap: {} },
        }
      )
    ).toThrow(/not available/);
  });

  it('resolveTaskEnv fails when portMap lacks a referenced attr', () => {
    expect(() =>
      resolveTaskEnv(
        {
          TEST_URL:
            'http://${{ baguette.tasks.postgres.container_hostname }}:${{ baguette.tasks.dev.SERVER_PORT }}/',
        },
        {
          configTaskKeys: ['postgres', 'dev'],
          dependsOnKeys: ['postgres', 'dev'],
          portMap: { postgres: { container_hostname: 'baguette_ab_postgres' } },
          interpolateOpts: { shortId: 'ab', secrets: {}, publicUri: '', servicesUriMap: {} },
        }
      )
    ).toThrow(/not available/);
  });

  it('interpolateString leaves host-port placeholders for interpolateConfigTaskPorts', () => {
    const cmd = 'http://127.0.0.1:${{ baguette.tasks.dev-server.VITE_PORT }}';
    expect(interpolateString(cmd, { shortId: 'x', secrets: {}, publicUri: '' })).toBe(cmd);
    expect(interpolateConfigTaskPorts(cmd, { 'dev-server': { VITE_PORT: 5173 } })).toBe(
      'http://127.0.0.1:5173'
    );
  });

  it('interpolateBaguetteConfig walks nested config strings', () => {
    const opts = { shortId: 'ab12', secrets: { DB_PASS: 'secret' }, publicUri: 'http://ab12.test' };
    const out = interpolateBaguetteConfig(
      {
        session: {
          env: { LABEL: 'sess-${{ baguette.session.short_id }}' },
          tasks: {
            db: {
              container: {
                image: 'app:${{ baguette.session.short_id }}',
                build: { args: { TOKEN: '${{ baguette.secrets.DB_PASS }}' } },
              },
            },
          },
        },
      },
      opts
    );
    expect(out.session.env.LABEL).toBe('sess-ab12');
    expect(out.session.tasks.db.container.image).toBe('app:ab12');
    expect(out.session.tasks.db.container.build.args.TOKEN).toBe('secret');
  });

  it('interpolateDockerContainer substitutes session placeholders in image and build', () => {
    const opts = { shortId: 'a3de4', secrets: { REGISTRY_TOKEN: 'tok' }, publicUri: '' };
    const container = interpolateDockerContainer(
      {
        image: 'fabricate:baguette-test-${{ baguette.session.short_id }}',
        build: {
          context: '.',
          args: { SESSION: '${{ baguette.session.short_id }}' },
        },
        persist: ['/data/${{ baguette.session.short_id }}'],
      },
      opts
    );
    expect(container.image).toBe('fabricate:baguette-test-a3de4');
    expect(container.build.args.SESSION).toBe('a3de4');
    expect(container.persist).toEqual(['/data/a3de4']);
  });

  it('interpolateDockerContainer substitutes placeholders in container.command', () => {
    const opts = { shortId: 'a3de4', secrets: {}, publicUri: '' };
    const container = interpolateDockerContainer(
      {
        image: 'postgres:16',
        command: 'postgres -c max_connections=${{ baguette.session.short_id }}',
      },
      opts
    );
    expect(container.command).toBe('postgres -c max_connections=a3de4');
  });

  it('interpolateDockerContainerTaskPorts substitutes host ports in container.command', () => {
    const container = interpolateDockerContainerTaskPorts(
      {
        image: 'app:dev',
        command: 'serve --port ${{ baguette.tasks.dev-server.VITE_PORT }}',
      },
      { 'dev-server': { VITE_PORT: 5173 } }
    );
    expect(container.command).toBe('serve --port 5173');
  });

  it('buildDockerTaskHostnames and interpolateString resolve container_hostname', () => {
    const config = {
      session: {
        tasks: { postgres: { type: 'docker', container: { image: 'postgres:16' } } },
      },
    };
    const hostnames = buildDockerTaskHostnames(config, 'a3de4');
    expect(hostnames.postgres).toBe('baguette_a3de4_postgres');
    const url = interpolateString(
      'postgres://u:p@${{ baguette.tasks.postgres.container_hostname }}:5432/app',
      { taskHostnames: hostnames }
    );
    expect(url).toBe('postgres://u:p@baguette_a3de4_postgres:5432/app');
  });

  it('buildDockerTaskImages and interpolateString resolve container_image', () => {
    const config = {
      session: {
        tasks: {
          postgres: { type: 'docker', container: { image: 'postgres:16' } },
          app: { type: 'docker', container: { build: { context: '.' } } },
        },
      },
    };
    const base = { shortId: 'a3de4', secrets: {}, publicUri: '', servicesUriMap: {} };
    const images = buildDockerTaskImages(config, 'a3de4', base);
    expect(images.postgres).toBe('postgres:16');
    expect(images.app).toBe('baguette_a3de4_app');
    const label = interpolateString('image=${{ baguette.tasks.postgres.container_image }}', {
      taskImages: images,
    });
    expect(label).toBe('image=postgres:16');
  });
});

describe('getAvailableCommands', () => {
  it('includes confirm on listed commands', () => {
    const commands = getAvailableCommands({
      session: {
        tasks: {
          'dev-data:persist': {
            run: './save.sh',
            confirm: true,
            description: 'Overwrite shared dev data',
          },
        },
      },
    });
    expect(commands).toEqual([
      {
        label: 'dev-data:persist',
        run: './save.sh',
        confirm: true,
        description: 'Overwrite shared dev data',
      },
    ]);
  });

  it('omits tasks with internal: true', () => {
    const commands = getAvailableCommands({
      session: {
        tasks: {
          'run-tests': { run: 'pnpm test' },
          postgres: {
            type: 'docker',
            internal: true,
            container: { image: 'postgres:16' },
          },
          seed: { run: 'pnpm seed', internal: true },
        },
      },
    });
    expect(commands.map((c) => c.label)).toEqual(['run-tests']);
  });

  it('includes depends_on when a task declares depends-on', () => {
    const commands = getAvailableCommands({
      session: {
        tasks: {
          postgres: {
            type: 'docker',
            container: { image: 'postgres:16' },
          },
          'run-tests': {
            run: 'pnpm test',
            'depends-on': ['postgres'],
          },
        },
      },
    });
    expect(commands).toEqual([
      {
        label: 'postgres',
        type: 'docker',
        image: 'postgres:16',
      },
      {
        label: 'run-tests',
        run: 'pnpm test',
        depends_on: ['postgres'],
      },
    ]);
  });
});

describe('getCustomChatRecipes', () => {
  it('parses top-level and session.recipes', () => {
    expect(
      getCustomChatRecipes({
        recipes: [{ label: 'Audit', prompt: 'Run audit.', description: 'Packages' }],
      })
    ).toEqual([
      {
        id: 'custom:audit',
        label: 'Audit',
        description: 'Packages',
        prompt: 'Run audit.',
        builtin: false,
      },
    ]);
    expect(
      getCustomChatRecipes({
        session: { recipes: [{ label: 'Lint', prompt: 'Fix lint.' }] },
      })
    ).toEqual([
      {
        id: 'custom:lint',
        label: 'Lint',
        description: null,
        prompt: 'Fix lint.',
        builtin: false,
      },
    ]);
  });

  it('rejects missing or non-string prompt', () => {
    expect(() => getCustomChatRecipes({ recipes: [{ label: 'X', prompt: '' }] })).toThrow(
      /recipes\[0\] is missing required "prompt"/
    );
    expect(() => getCustomChatRecipes({ recipes: [{ label: 'X' }] })).toThrow(
      /recipes\[0\] is missing required "prompt"/
    );
    expect(() => getCustomChatRecipes({ recipes: [{ label: 'X', prompt: null }] })).toThrow(
      /recipes\[0\] is missing required "prompt"/
    );
  });

  it('rejects duplicate labels', () => {
    expect(() =>
      getCustomChatRecipes({
        recipes: [
          { label: 'Audit', prompt: 'a' },
          { label: 'audit', prompt: 'b' },
        ],
      })
    ).toThrow(/Duplicate recipes label/);
  });
});

describe('resolveSessionChatRecipes', () => {
  it('returns built-ins when custom recipes fail validation', () => {
    const { recipes, config_error } = resolveSessionChatRecipes(
      { recipes: { bad: true } },
      { agent_type: 'builder' }
    );
    expect(config_error).toMatch(/recipes must be an array/);
    expect(recipes.map((r) => r.id)).toEqual(['git_sync', 'check_ci', 'check_comments']);
  });

  it('omits config_error when config is valid', () => {
    const result = resolveSessionChatRecipes({ recipes: [{ label: 'Custom', prompt: 'Go.' }] }, {});
    expect(result.config_error).toBeUndefined();
    expect(result.recipes).toHaveLength(4);
  });
});

describe('resolveServicesConfig', () => {
  it('resolves preview services when tasks are top-level', () => {
    const services = resolveServicesConfig({
      tasks: {
        'dev-server': { run: 'pnpm dev --port $PORT', ports: ['PORT'] },
      },
      services: {
        app: { task: 'dev-server', expose: 'PORT' },
      },
    });
    expect(services).toHaveLength(1);
    expect(services[0].name).toBe('app');
    expect(services[0].taskKey).toBe('dev-server');
  });
});

describe('getSessionChatRecipes', () => {
  it('merges built-in and custom recipes', () => {
    const recipes = getSessionChatRecipes({
      recipes: [{ label: 'Custom', prompt: 'Do custom work.' }],
    });
    expect(recipes.map((r) => r.label)).toEqual([
      'Git sync',
      'Check CI',
      'Check comments',
      'Custom',
    ]);
  });
});

describe('loadBaguetteConfig', () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baguette-config-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('loads .baguette.yaml', async () => {
    await fs.promises.writeFile(
      path.join(tmpDir, CONFIG_FILENAME),
      'config:\n  session:\n    tasks:\n      test:\n        run: echo hi\n'
    );
    const config = await loadBaguetteConfig(tmpDir);
    expect(config.session.tasks.test.run).toBe('echo hi');
  });

  it('accepts a top-level config object without a config: wrapper', async () => {
    await fs.promises.writeFile(
      path.join(tmpDir, CONFIG_FILENAME),
      'session:\n  init: pnpm install\n'
    );
    const config = await loadBaguetteConfig(tmpDir);
    expect(config.session.init).toBe('pnpm install');
  });

  it('returns null when no config file exists', async () => {
    clearBaguetteConfigCache();
    expect(await loadBaguetteConfig(tmpDir)).toBeNull();
  });

  it('caches parsed config on unchanged mtime/size and invalidates when modified', async () => {
    clearBaguetteConfigCache();
    const filePath = path.join(tmpDir, CONFIG_FILENAME);
    await fs.promises.writeFile(filePath, 'session:\n  init: echo first\n');

    const readSpy = vi.spyOn(fs.promises, 'readFile');
    try {
      const first = await loadBaguetteConfig(tmpDir);
      const second = await loadBaguetteConfig(tmpDir);
      expect(first.session.init).toBe('echo first');
      expect(second).toEqual(first);
      expect(readSpy).toHaveBeenCalledTimes(1);

      await fs.promises.writeFile(filePath, 'session:\n  init: echo updated\n');
      const nextTime = new Date(Date.now() + 2000);
      await fs.promises.utimes(filePath, nextTime, nextTime);

      const third = await loadBaguetteConfig(tmpDir);
      expect(third.session.init).toBe('echo updated');
      expect(readSpy).toHaveBeenCalledTimes(2);
    } finally {
      readSpy.mockRestore();
      clearBaguetteConfigCache();
    }
  });
});

describe('readBaguetteConfigRaw', () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baguette-raw-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns raw yaml text', async () => {
    const text = 'session:\n  init: pnpm install\n';
    await fs.promises.writeFile(path.join(tmpDir, CONFIG_FILENAME), text);
    expect(await readBaguetteConfigRaw(tmpDir)).toEqual({ yaml: text });
  });

  it('returns missing when no config file exists', async () => {
    expect(await readBaguetteConfigRaw(tmpDir)).toEqual({ missing: true });
  });
});

describe('loadBaguetteAgentPrompt', () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baguette-agent-prompt-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('reads .baguette/agents/builder.md', async () => {
    await fs.promises.mkdir(path.join(tmpDir, '.baguette', 'agents'), { recursive: true });
    await fs.promises.writeFile(
      path.join(tmpDir, '.baguette', 'agents', 'builder.md'),
      'Use vitest.\n'
    );
    const { loadBaguetteAgentPrompt } = await import('../baguette-config.js');
    expect(await loadBaguetteAgentPrompt(tmpDir, 'builder')).toBe('Use vitest.');
  });

  it('returns null when the role file is missing', async () => {
    const { loadBaguetteAgentPrompt } = await import('../baguette-config.js');
    expect(await loadBaguetteAgentPrompt(tmpDir, 'reviewer')).toBeNull();
  });
});

describe('resolveServicesConfig', () => {
  it('skips an invalid service and keeps the valid ones', () => {
    const services = resolveServicesConfig({
      session: {
        tasks: {
          'dev-server': { run: 'pnpm dev', ports: ['VITE_PORT:5173'] },
          api: { run: 'pnpm api' },
        },
      },
      services: {
        app: { task: 'dev-server', expose: 'VITE_PORT' },
        broken: { task: 'missing-task' },
        web: { task: 'api' },
      },
    });
    expect(services.map((s) => s.name)).toEqual(['app', 'web']);
    expect(services[0].taskKey).toBe('dev-server');
  });

  it('returns null when the config failed to load', () => {
    expect(resolveServicesConfig({ error: 'parse failed', services: { app: { task: 'x' } } })).toBe(
      null
    );
  });
});
