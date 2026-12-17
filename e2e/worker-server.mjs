import { spawn } from 'node:child_process';
import { cp, mkdir, rm } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_ROOT_DATA_DIR, E2E_TEMPLATE_DATA_DIR } from './global-setup.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAX_LOG_CHARS = 16_000;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free TCP port')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function appendTail(current, chunk) {
  const combined = current + chunk;
  if (combined.length <= MAX_LOG_CHARS) return combined;
  return combined.slice(-MAX_LOG_CHARS);
}

function spawnTracked(command, args, env, label) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  let exitInfo = null;

  child.stdout?.on('data', (buf) => {
    logs = appendTail(logs, buf.toString('utf8'));
  });
  child.stderr?.on('data', (buf) => {
    logs = appendTail(logs, buf.toString('utf8'));
  });
  child.once('exit', (code, signal) => {
    exitInfo = { code, signal };
  });

  return {
    child,
    label,
    getLogs: () => logs,
    getExitInfo: () => exitInfo,
  };
}

async function waitForReady(url, tracked, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exit = tracked.getExitInfo();
    if (exit) {
      throw new Error(
        `${tracked.label} exited before becoming ready (${
          exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`
        })\n${tracked.getLogs()}`
      );
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Timed out waiting for ${tracked.label} at ${url} after ${timeoutMs}ms\n${tracked.getLogs()}`
  );
}

async function stopChild(child, timeoutMs = 5_000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    child.once('exit', done);
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited
      }
      done();
    }, timeoutMs);
    timer.unref?.();
    try {
      child.kill('SIGTERM');
    } catch {
      done();
    }
  });
}

function runCommand(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout?.on('data', (buf) => {
      logs += buf.toString('utf8');
    });
    child.stderr?.on('data', (buf) => {
      logs += buf.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} ${args.join(' ')} failed (${
            signal ? `signal ${signal}` : `exit ${code}`
          })\n${logs}`
        )
      );
    });
  });
}

function buildWorkerAppEnv({ appPort, slackPort, dataDir }) {
  const env = { ...process.env };
  delete env.DEV_USER_GH_KEY;
  delete env.VITE_SERVER_ENABLED;
  delete env.SOCKET_PATH;

  env.NODE_ENV = 'development';
  env.ENABLE_MOCK_AGENT = 'true';
  env.MOCK_AGENT_SLEEP_MS = process.env.MOCK_AGENT_SLEEP_MS ?? '0';
  env.MOCK_AGENT_STEP_DELAY_MS = process.env.MOCK_AGENT_STEP_DELAY_MS ?? '0';
  env.DATA_DIR = dataDir;
  env.PORT = String(appPort);
  env.PUBLIC_HOST = `http://127.0.0.1:${appPort}`;
  env.SLACK_BOT_TOKEN = '';
  env.SLACK_APP_TOKEN = '';
  env.SLACK_API_URL = `http://127.0.0.1:${slackPort}/api`;
  return env;
}

/**
 * Starts an isolated Baguette server + Slack mock for a single Playwright worker.
 *
 * Default: copy `.data-e2e/template/` (migrated + e2e-seeded).
 * `{ empty: true }`: migrate a fresh DATA_DIR with no users so bootstrap/onboarding
 * can see an unclaimed instance. Uses a separate directory so it does not replace
 * the seeded worker copy.
 */
export async function startWorkerServers(workerIndex, { empty = false } = {}) {
  const [appPort, slackPort] = await Promise.all([getFreePort(), getFreePort()]);
  const dataDir = join(
    E2E_ROOT_DATA_DIR,
    empty ? `worker-${workerIndex}-empty` : `worker-${workerIndex}`
  );

  await rm(dataDir, { recursive: true, force: true });
  if (empty) {
    await mkdir(dataDir, { recursive: true });
    await runCommand('npm', ['run', 'migrate'], {
      ...process.env,
      NODE_ENV: 'development',
      DATA_DIR: dataDir,
    });
  } else {
    await cp(E2E_TEMPLATE_DATA_DIR, dataDir, { recursive: true });
  }

  const slackEnv = {
    ...process.env,
    E2E_SLACK_PORT: String(slackPort),
  };
  const appEnv = buildWorkerAppEnv({ appPort, slackPort, dataDir });

  const slackProc = spawnTracked(
    process.execPath,
    [join(ROOT, 'e2e', 'slack-mock.mjs')],
    slackEnv,
    `slack-mock (worker ${workerIndex}, port ${slackPort})`
  );
  const appProc = spawnTracked(
    process.execPath,
    [join(ROOT, 'server', 'index.js')],
    appEnv,
    `baguette-server (worker ${workerIndex}, port ${appPort})`
  );

  const killOnExit = () => {
    try {
      appProc.child.kill('SIGKILL');
    } catch {
      // Ignore
    }
    try {
      slackProc.child.kill('SIGKILL');
    } catch {
      // Ignore
    }
  };
  process.once('exit', killOnExit);

  const stop = async () => {
    process.off('exit', killOnExit);
    await Promise.all([stopChild(appProc.child), stopChild(slackProc.child)]);
  };

  try {
    await Promise.all([
      waitForReady(`http://127.0.0.1:${slackPort}/__calls`, slackProc, 30_000),
      waitForReady(`http://127.0.0.1:${appPort}/up`, appProc, 60_000),
    ]);
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    appPort,
    slackPort,
    baseURL: `http://127.0.0.1:${appPort}`,
    slackURL: `http://127.0.0.1:${slackPort}`,
    dataDir,
    stop,
  };
}
