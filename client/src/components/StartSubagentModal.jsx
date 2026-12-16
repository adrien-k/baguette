import { useCallback, useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import Modal, { ModalHeader } from './Modal.jsx';
import AgentMessageComposer from './AgentMessageComposer.jsx';
import FileAttachmentPicker from './FileAttachmentPicker.jsx';
import { useAgentConfigs } from '../hooks/useAgentConfigs.js';
import { useAgentConfigModels } from '../hooks/useAgentConfigModels.js';
import { useCursorModelPrefs } from '../hooks/useAgentPreferences.js';
import { defaultModelForSdk, paramsJsonForModelChange } from '../utils/models.js';
import { localStateFromConfigDefault } from '../utils/agentConfigDefaultModel.js';
import { isMobile } from '../utils/isMobile.js';

const ADD_BUILDER_PLACEHOLDER =
  'Optional — leave empty to open the builder with no initial message';

function paramsJsonFromValue(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export default function StartSubagentModal({
  initialPrompt = '',
  initialFiles = [],
  recipes = [],
  initialAgentConfigId = null,
  initialModel = null,
  initialModelParams = null,
  onConfirm,
  onCancel,
  saving = false,
}) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [files, setFiles] = useState(() => (Array.isArray(initialFiles) ? [...initialFiles] : []));
  const [fileError, setFileError] = useState(null);
  const [configId, setConfigId] = useState(
    initialAgentConfigId != null ? Number(initialAgentConfigId) : null
  );
  const [model, setModel] = useState(initialModel || null);
  const [modelParamsJson, setModelParamsJson] = useState(paramsJsonFromValue(initialModelParams));

  const { configOptions: agentConfigOptions, loading: configsLoading } = useAgentConfigs();
  const { models, stale: modelsStale } = useAgentConfigModels(configId, {
    enabled: configId != null,
  });
  const modelsLoading = modelsStale && !models.length;
  const { cursorModelPrefs, setCursorModelPref } = useCursorModelPrefs();

  const trimmedPrompt = prompt.trim();
  const busy = saving;
  const canStart = !busy;

  const handleComposerModelChange = useCallback((modelId, paramsJson) => {
    setModel(modelId || null);
    setModelParamsJson(paramsJson ?? null);
  }, []);

  const handleAgentConfigChange = useCallback(
    (nextKey) => {
      const nextId = Number(nextKey);
      setConfigId(nextId);
      const picked = agentConfigOptions.find((c) => c.key === String(nextKey));
      const fromDefault = localStateFromConfigDefault(picked);
      setModel(fromDefault.model || null);
      setModelParamsJson(fromDefault.modelParamsJson);
    },
    [agentConfigOptions]
  );

  useEffect(() => {
    if (configId == null || modelsStale || !models.length) return;
    if (model && models.some((m) => m.id === model)) return;
    const fallback = defaultModelForSdk(models);
    if (!fallback) return;
    handleComposerModelChange(fallback.id, paramsJsonForModelChange(fallback, cursorModelPrefs));
  }, [configId, model, models, modelsStale, cursorModelPrefs, handleComposerModelChange]);

  const handleRecipeSelect = useCallback((recipePrompt) => {
    setPrompt(recipePrompt);
  }, []);

  const handleConfirm = async () => {
    if (!canStart || saving) return;
    setFileError(null);
    const result = await onConfirm({
      name: '',
      prompt: trimmedPrompt,
      agent_config_id: configId,
      model,
      model_params: modelParamsJson,
      files,
    });
    if (result?.ok === false && result.fileError) {
      setFileError(result.fileError);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    void handleConfirm();
  };

  const handleAddFiles = (picked) => {
    setFileError(null);
    setFiles((prev) => [...prev, ...picked]);
  };

  const handleRemoveFile = (index) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  return (
    <Modal maxWidth="max-w-lg">
      <ModalHeader title="Add builder" icon={Bot} onClose={busy ? undefined : onCancel} />
      <form onSubmit={handleSubmit}>
        <FileAttachmentPicker
          className="w-full"
          files={files}
          onAdd={handleAddFiles}
          onRemove={handleRemoveFile}
          error={fileError}
        >
          {({ attachButton }) => (
            <AgentMessageComposer
              skipColumn
              skipForm
              formClassName=""
              value={prompt}
              onChange={setPrompt}
              onSubmit={handleSubmit}
              placeholder={ADD_BUILDER_PLACEHOLDER}
              disabled={busy}
              sending={saving}
              rows={2}
              resizable
              textareaId="add-builder-prompt"
              autoFocus={!isMobile()}
              agentConfigKey={configId != null ? String(configId) : null}
              model={model || ''}
              params={modelParamsJson}
              models={configId != null ? models : []}
              cursorModelPrefs={cursorModelPrefs}
              onCursorModelPrefChange={setCursorModelPref}
              onModelChange={handleComposerModelChange}
              showAutoPushParam={false}
              agentConfigOptions={agentConfigOptions}
              onAgentConfigChange={handleAgentConfigChange}
              configsLoading={configsLoading}
              modelsLoading={modelsLoading}
              canSend={canStart}
              submitDisabled={!canStart}
              submitLabel="Add builder"
              toolbarExtra={attachButton}
              recipes={recipes}
              onRecipeSelect={handleRecipeSelect}
            />
          )}
        </FileAttachmentPicker>
      </form>
    </Modal>
  );
}
