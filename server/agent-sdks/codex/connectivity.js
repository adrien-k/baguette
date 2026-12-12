import os from 'node:os';
import { AcpProcessClient } from '../acp/acp-client.ts';
import { buildCodexEnv, extraEnvFromConfig, resolveCodexAcpBinary } from './env.js';
import { mapCodexSessionModels, openEphemeralCodexSession } from './models.js';
import { CODEX_ACP_INSTALL_HINT } from './meta.js';

const CODEX_TEST_TIMEOUT_MS = 25_000;

function isAuthError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code === -32000) return true;
  const msg = typeof err.message === 'string' ? err.message.toLowerCase() : '';
  return msg.includes('authentication required') || msg.includes('auth required');
}

function formatCliError(err, binary) {
  if (err && typeof err === 'object' && err.code === 'ENOENT') {
    return `Codex ACP adapter (${binary}) not found. ${CODEX_ACP_INSTALL_HINT}`;
  }
  return err?.message ?? 'Failed to start Codex ACP adapter';
}

function modelsCheckDetail(count) {
  if (count <= 0) return 'No models returned';
  if (count === 1) return '1 model available';
  return `${count} models available`;
}

/**
 * Validate the Codex ACP adapter, authentication, and model catalog.
 *
 * @param {object | null | undefined} config
 * @param {{ spawnClient?: Function, timeoutMs?: number }} [opts]
 */
export async function runCodexConnectivityTest(
  config,
  { spawnClient, timeoutMs = CODEX_TEST_TIMEOUT_MS, user = null } = {}
) {
  const extraEnv = extraEnvFromConfig(config);
  const binary = resolveCodexAcpBinary(extraEnv);
  const env = buildCodexEnv(config, user);
  const apiKey = typeof config?.api_key === 'string' ? config.api_key.trim() : '';

  const client = spawnClient
    ? spawnClient({ binary, args: [], cwd: os.tmpdir(), env })
    : AcpProcessClient.spawn({ binary, args: [], cwd: os.tmpdir(), env });

  let timer;
  const runProbe = async () => {
    const { init, sessionResult } = await openEphemeralCodexSession(client, {
      apiKey: apiKey || null,
      cwd: os.tmpdir(),
    });
    if (sessionResult?.sessionId) {
      await client.closeSession(sessionResult.sessionId);
    }
    return { init, sessionResult };
  };

  try {
    const { init, sessionResult } = await Promise.race([
      runProbe(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`)),
          timeoutMs
        );
      }),
    ]);

    const agentName = init?.agentInfo?.name ?? 'Codex ACP';
    const agentVersion = init?.agentInfo?.version ? ` v${init.agentInfo.version}` : '';
    const models = mapCodexSessionModels(sessionResult);
    const modelIds = models.map((m) => m.id);
    const checks = [
      {
        id: 'cli',
        label: 'Codex ACP (codex-acp)',
        ok: true,
        detail: `${agentName}${agentVersion}`,
      },
      {
        id: 'auth',
        label: 'Authentication',
        ok: true,
        detail: apiKey ? 'Using CODEX_API_KEY' : 'Using local Codex login',
      },
      {
        id: 'models',
        label: 'Models',
        ok: modelIds.length > 0 ? true : null,
        detail: modelsCheckDetail(modelIds.length),
      },
    ];
    const required = checks.filter((c) => c.ok !== null);
    return { ok: required.every((c) => c.ok), models: modelIds, checks };
  } catch (err) {
    if (isAuthError(err)) {
      return {
        ok: false,
        models: [],
        checks: [
          { id: 'cli', label: 'Codex ACP (codex-acp)', ok: true },
          {
            id: 'auth',
            label: 'Authentication',
            ok: false,
            detail:
              'Authentication required. Run `codex login` on this machine or provide an OpenAI API key.',
          },
        ],
      };
    }
    return {
      ok: false,
      models: [],
      checks: [
        {
          id: 'cli',
          label: 'Codex ACP (codex-acp)',
          ok: false,
          detail: formatCliError(err, binary),
        },
      ],
    };
  } finally {
    if (timer) clearTimeout(timer);
    await client.close();
  }
}
