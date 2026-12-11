/**
 * Live Codex SDK turn via `codex-acp`.
 * Skips unless SDK_TESTS_CODEX_MODEL or SDK_TESTS_CODEX=1 is set (see `.env.example`).
 */
import { describe, it } from 'vitest';
import {
  liveBashStdoutTimeoutMs,
  liveSdkSuiteTimeoutMs,
  readLiveSdkEnv,
} from '../../../test-utils/sdk-live-env.js';

const env = readLiveSdkEnv('codex');

describe.skipIf(!env.enabled)('codex live SDK', () => {
  it(
    'listModels, connectivity, completeText, builder turn, and reviewer turn',
    { timeout: liveSdkSuiteTimeoutMs(env) },
    async () => {
      const { runLiveSdkSuite } = await import('../../../test-utils/sdk-live.js');
      await runLiveSdkSuite('codex');
    }
  );

  it(
    'persists bash stdout on completed bash tool_call rows',
    { timeout: liveBashStdoutTimeoutMs(env) },
    async () => {
      const { runLiveBashStdoutSuite } = await import('../../../test-utils/sdk-live.js');
      await runLiveBashStdoutSuite('codex');
    }
  );
});
