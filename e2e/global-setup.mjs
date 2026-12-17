import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const E2E_ROOT_DATA_DIR = join(ROOT, '.data-e2e');
export const E2E_TEMPLATE_DATA_DIR = join(E2E_ROOT_DATA_DIR, 'template');

function runCommand(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} ${args.join(' ')} failed (${signal ? `signal ${signal}` : `exit ${code}`})`
        )
      );
    });
  });
}

function buildTemplateEnv() {
  const env = { ...process.env };
  delete env.DEV_USER_GH_KEY;
  delete env.VITE_SERVER_ENABLED;
  delete env.SOCKET_PATH;
  env.NODE_ENV = 'development';
  env.ENABLE_MOCK_AGENT = 'true';
  env.DATA_DIR = E2E_TEMPLATE_DATA_DIR;
  env.PUBLIC_HOST = 'http://127.0.0.1:3010';
  return env;
}

/**
 * Playwright globalSetup:
 * 1. Builds the client bundle once (unless E2E_SKIP_BUILD=1 and client/dist exists).
 * 2. Migrates + seeds a clean template SQLite DB + encryption.key under `.data-e2e/template/`.
 *
 * Each Playwright worker copies `.data-e2e/template/` into its own `.data-e2e/worker-<N>/`
 * directory and boots an isolated Baguette server + Slack mock on free ports.
 */
export default async function globalSetup() {
  await rm(E2E_ROOT_DATA_DIR, { recursive: true, force: true });
  await mkdir(E2E_TEMPLATE_DATA_DIR, { recursive: true });

  const env = buildTemplateEnv();

  const skipBuild =
    process.env.E2E_SKIP_BUILD === '1' && existsSync(join(ROOT, 'client', 'dist', 'index.html'));
  if (!skipBuild) {
    await runCommand('npm', ['run', 'build'], env);
  }

  await runCommand('npm', ['run', 'migrate'], env);
  await runCommand('npm', ['run', 'seed:e2e'], env);
}
