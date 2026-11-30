import { useState } from 'react';
import { agentConfigsService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import { formatAgentSdkDisplayName } from '@baguette/shared/agent-sdk-display.js';
import { TestConnectionButton } from './ConfigActionButtons.jsx';
import ConnectionCheckResult from './ConnectionCheckResult.jsx';

/**
 * "Test connection" for agent credentials (Settings → Agent).
 */
export default function AgentTestButton({
  sdk = 'claude',
  agentConfigId = null,
  fields = {},
  testRequest = null,
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);

  const request =
    testRequest ?? (agentConfigId != null ? { id: agentConfigId, ...fields } : { sdk, ...fields });
  const canTest = request.id != null || request.sdk != null;

  const runTest = async () => {
    if (!canTest) return;
    setTesting(true);
    setResult(null);
    try {
      const res = await agentConfigsService.testConnectivity(request);
      setResult(res);
    } catch (err) {
      toastError(`${formatAgentSdkDisplayName(sdk)} connection test failed`, err);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div>
      <TestConnectionButton size="md" testing={testing} disabled={!canTest} onClick={runTest} />
      <ConnectionCheckResult result={result} className="mt-2" />
    </div>
  );
}
