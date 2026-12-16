import { useState } from 'react';
import { agentsService } from '../../feathers.js';
import { useAgentConfigs } from '../../hooks/useAgentConfigs.js';
import { modelPatchFromConfigDefault } from '../../utils/agentConfigDefaultModel.js';
import { toastFeathersError } from '../../utils/toastError.jsx';

/** Model picker and agent-configuration switch for the active chat agent. */
export function useSessionAgentControls({ session, activeAgent }) {
  const { configOptions } = useAgentConfigs();
  const [pendingAgentConfigId, setPendingAgentConfigId] = useState(null);
  const [switchingAgentSdk, setSwitchingAgentSdk] = useState(false);

  const handleModelChange = (modelId, modelParams = null) => {
    if (!session?.id) return;
    const patch = { model: modelId, model_params: modelParams };
    if (!activeAgent?.id) return;
    agentsService
      .patch(activeAgent.id, patch)
      .catch((err) => toastFeathersError('Failed to change model', err));
  };

  const applyAgentConfigChange = async (configId, { clearModel = false } = {}) => {
    if (!session?.id || !configId || switchingAgentSdk) return;
    const picked = configOptions.find((c) => c.key === String(configId));
    if (!activeAgent?.id) return;
    setSwitchingAgentSdk(true);
    try {
      await agentsService.patch(activeAgent.id, {
        agent_config_id: Number(configId),
        agent_sdk: picked?.sdk ?? undefined,
        ...modelPatchFromConfigDefault(picked, { clearIfMissing: clearModel }),
      });
      setPendingAgentConfigId(null);
    } catch (err) {
      toastFeathersError('Failed to switch agent configuration', err);
    } finally {
      setSwitchingAgentSdk(false);
    }
  };

  const handleAgentConfigChangeRequest = (configId) => {
    if (!session?.id || session?.archived_at || session?.status === 'archiving') return;
    const isReviewer = activeAgent?.agent_type === 'reviewer';
    const currentConfigId = isReviewer
      ? (activeAgent?.agent_config_id ?? session.review_agent_config_id)
      : (activeAgent?.agent_config_id ?? session.agent_config_id);
    if (!configId || String(configId) === String(currentConfigId)) return;
    const next = configOptions.find((c) => c.key === String(configId));
    const current = configOptions.find((c) => c.key === String(currentConfigId));
    const currentSdk = current?.sdk ?? session.agent_sdk;
    const nextSdk = next?.sdk;
    if (nextSdk && currentSdk && String(nextSdk) === String(currentSdk)) {
      void applyAgentConfigChange(configId);
      return;
    }
    setPendingAgentConfigId(configId);
  };

  const handleAgentSdkSwitchCancel = () => {
    if (switchingAgentSdk) return;
    setPendingAgentConfigId(null);
  };

  const handleAgentSdkSwitchConfirm = () => {
    if (!pendingAgentConfigId) return;
    void applyAgentConfigChange(pendingAgentConfigId, { clearModel: true });
  };

  return {
    configOptions,
    pendingAgentConfigId,
    switchingAgentSdk,
    handleModelChange,
    handleAgentConfigChangeRequest,
    handleAgentSdkSwitchCancel,
    handleAgentSdkSwitchConfirm,
  };
}
