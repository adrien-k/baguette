import type { AgentApp } from '../../services/feathers/agent-service-types.ts';
import type { AcpClientLike } from '../acp/acp-client.ts';
import { AcpProcessDriver, type AcpProcessDriverConfig } from '../acp/acp-process-driver.ts';
import {
  codexSessionEnv,
  extraEnvFromConfig,
  resolveCodexAcpBinary,
  buildCodexEnv,
} from './env.js';
import { codexReasoningEffortFromModelParams } from './model-params.js';
import { CODEX_ACP_AUTH_METHOD } from './meta.js';
import { recordCodexTurnUsage } from './record-turn-usage.js';

export async function applyCodexSessionModel({
  client,
  sessionId,
  model,
  modelParams,
}: {
  client: AcpClientLike;
  sessionId: string;
  model: string;
  modelParams?: unknown;
}): Promise<void> {
  try {
    await client.setConfigOption(sessionId, 'model', model);
  } catch {
    await client.setModel(sessionId, model);
  }

  const effort = codexReasoningEffortFromModelParams(modelParams);
  if (!effort) return;
  try {
    await client.setConfigOption(sessionId, 'reasoning_effort', effort);
  } catch {
    // Some models do not expose a reasoning-effort option.
  }
}

export function createCodexDriver(
  { app, config }: { app: AgentApp; config: Record<string, unknown> | null },
  overrides: Partial<AcpProcessDriverConfig> = {}
): AcpProcessDriver {
  return new AcpProcessDriver(
    {
      // `codex-acp` is the ACP server itself. An empty arg list avoids the
      // Antigravity default (`agy acp --dangerously-skip-permissions …`).
      binary: (cfg) => resolveCodexAcpBinary(extraEnvFromConfig(cfg)),
      args: [],
      env: (cfg) => buildCodexEnv(cfg),
      sessionEnv: ({ userId }) => codexSessionEnv(config, userId),
      authMethod: CODEX_ACP_AUTH_METHOD,
      modelSelection: 'configOption',
      systemPromptMetaKey: 'codex',
      applyModel: applyCodexSessionModel,
      recordTurnUsage: async (opts) => {
        await recordCodexTurnUsage(app, opts.session, opts.usage, {
          turnModel: opts.turnModel,
          patchSessionCost: opts.patchSessionCost,
          agentConfigId: opts.agentConfigId,
          agentId: opts.agentId,
        });
      },
      ...overrides,
    },
    config
  );
}
