import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { agentModelPresetsService } from '../../feathers.js';
import { agentModelPresetKeys } from '../../queries/keys.js';
import { toastError } from '../../utils/toastError.jsx';
import AgentConfigLogo from '../../components/AgentConfigLogo.jsx';
import { useAgentConfigs } from '../../hooks/useAgentConfigs.js';
import { useAgentModelPresets } from '../../hooks/useAgentModelPresets.js';
import DefaultAgentPicker from '../../components/settings/DefaultAgentPicker.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import Toggle from '../../components/Toggle.jsx';
import { SettingsSection } from '../../components/SettingsSection.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
} from '../../components/ConfigActionButtons.jsx';
import {
  DANGER_BUTTON_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';
import { TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import { formatAgentSdkDisplayName } from '@baguette/shared/agent-sdk-display.js';

const CHECKBOX_CLASS = 'rounded border-strong text-accent focus:ring-brand/50';

function ScopeCheckbox({ checked, onChange, title, children }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-secondary" title={title}>
      <input type="checkbox" className={CHECKBOX_CLASS} checked={checked} onChange={onChange} />
      {children}
    </label>
  );
}

/** Provider icon for a preset's agent configuration (SDK default mark as fallback). */
function PresetProviderIcon({ preset, configById }) {
  const config = configById.get(String(preset.agent_config_id)) ?? null;
  return (
    <span
      className="inline-flex shrink-0"
      title={config?.label ?? formatAgentSdkDisplayName(preset.agent_sdk)}
    >
      <AgentConfigLogo
        sdk={config?.sdk ?? preset.agent_sdk}
        logo={config?.logo ?? null}
        className="w-3.5 h-3.5 shrink-0"
        size={14}
      />
    </span>
  );
}

function formatEnabledModes(preset) {
  const modes = [];
  if (preset.for_subagents) modes.push('Subagents');
  if (preset.for_new_sessions) modes.push('New sessions');
  return modes.length ? `Enables: ${modes.join(' · ')}` : 'Enables: none';
}

function PresetFormModal({ open, preset, onClose, onSaved }) {
  const [description, setDescription] = useState('');
  const [configId, setConfigId] = useState(null);
  const [model, setModel] = useState(null);
  const [modelParamsJson, setModelParamsJson] = useState(null);
  const [forSubagents, setForSubagents] = useState(true);
  const [forNewSessions, setForNewSessions] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDescription(preset?.description ?? '');
    setConfigId(preset?.agent_config_id ?? null);
    setModel(preset?.model ?? null);
    setModelParamsJson(preset?.model_params?.length ? JSON.stringify(preset.model_params) : null);
    setForSubagents(preset ? Boolean(preset.for_subagents) : true);
    setForNewSessions(preset ? Boolean(preset.for_new_sessions) : true);
  }, [open, preset]);

  const canSave = description.trim() && configId != null && model && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    const payload = {
      description: description.trim(),
      agent_config_id: configId,
      model,
      for_subagents: forSubagents,
      for_new_sessions: forNewSessions,
      ...(modelParamsJson ? { model_params: JSON.parse(modelParamsJson) } : {}),
    };
    try {
      if (preset?.id) {
        await agentModelPresetsService.patch(preset.id, payload);
      } else {
        await agentModelPresetsService.create(payload);
      }
      onSaved();
      onClose();
    } catch (err) {
      toastError('Failed to save preset model', err);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader title={preset ? 'Edit preset model' : 'Add preset model'} onClose={onClose} />
      <div className="space-y-4">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-faint">Description</span>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. use to build clearly defined todos"
            className="w-full rounded-lg border border-line bg-control px-3 py-2 text-sm text-heading"
          />
        </label>
        <DefaultAgentPicker
          title="Agent configuration and model"
          description="SDK comes from the configuration you pick."
          inheritLabel="Select a configuration"
          configId={configId}
          onConfigIdChange={setConfigId}
          model={model}
          modelParamsJson={modelParamsJson}
          onModelChange={setModel}
          onModelParamsJsonChange={setModelParamsJson}
          allowInherit={false}
        />
        <div className="space-y-1">
          <span className="text-xs font-medium text-faint">Usable by</span>
          <div className="flex gap-4">
            <ScopeCheckbox
              checked={forSubagents}
              onChange={(e) => setForSubagents(e.target.checked)}
              title="Agents can pick this preset when starting subagents."
            >
              Subagents
            </ScopeCheckbox>
            <ScopeCheckbox
              checked={forNewSessions}
              onChange={(e) => setForNewSessions(e.target.checked)}
              title="Agents can pick this preset when creating new sessions and loops."
            >
              New sessions
            </ScopeCheckbox>
          </div>
        </div>
      </div>
      <ModalActions className="flex justify-end gap-2 mt-6">
        <button type="button" className={GHOST_BUTTON_CLASS} onClick={onClose} disabled={saving}>
          Cancel
        </button>
        <button
          type="button"
          className={PRIMARY_BUTTON_SIZED}
          disabled={!canSave}
          onClick={handleSave}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </ModalActions>
    </Modal>
  );
}

export default function AgentPresetModelsSection() {
  const { configOptions, loading: configsLoading } = useAgentConfigs();
  const { presets, loading } = useAgentModelPresets();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const configById = useMemo(() => new Map(configOptions.map((c) => [c.key, c])), [configOptions]);

  const invalidatePresets = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: agentModelPresetKeys.all,
      refetchType: 'active',
    });
  }, [queryClient]);

  const patchFlag = useMutation({
    mutationFn: ({ id, field, value }) => agentModelPresetsService.patch(id, { [field]: value }),
    // Flip the row optimistically so the toggle reacts instantly; the SSE
    // patch event plus the settle invalidation reconcile with the server row.
    onMutate: async ({ id, field, value }) => {
      await queryClient.cancelQueries({ queryKey: agentModelPresetKeys.all });
      queryClient.setQueryData(agentModelPresetKeys.list(), (rows) =>
        rows?.map((row) => (row.id === id ? { ...row, [field]: value } : row))
      );
    },
    onError: (err) => toastError('Failed to update preset model', err),
    onSettled: invalidatePresets,
  });

  const removePreset = useMutation({
    mutationFn: (id) => agentModelPresetsService.remove(id),
    onError: (err) => toastError('Failed to delete preset model', err),
    onSettled: invalidatePresets,
  });

  const handlePatchFlag = (preset, field, value) => {
    setBusyId(preset.id);
    patchFlag.mutate({ id: preset.id, field, value }, { onSettled: () => setBusyId(null) });
  };

  const handleConfirmDelete = () => {
    if (!confirmRemove) return;
    const id = confirmRemove.id;
    setDeletingId(id);
    removePreset.mutate(id, {
      onSuccess: () => setConfirmRemove(null),
      onSettled: () => setDeletingId(null),
    });
  };

  let listContent;
  if (loading) {
    listContent = <p className="text-sm text-faint">Loading preset models…</p>;
  } else if (presets.length === 0) {
    listContent = <ConfigListEmpty>No preset models yet.</ConfigListEmpty>;
  } else {
    listContent = (
      <ConfigList>
        {presets.map((preset) => (
          <ConfigListItem
            key={preset.id}
            dimmed={!preset.enabled}
            leading={
              <Toggle
                checked={Boolean(preset.enabled)}
                disabled={busyId === preset.id}
                onChange={(value) => handlePatchFlag(preset, 'enabled', value)}
                title={preset.enabled ? 'Turn preset off' : 'Turn preset on'}
                aria-label={`Toggle ${preset.description}`}
              />
            }
            actions={
              <>
                <ConfigEditButton
                  onClick={() => {
                    setEditing(preset);
                    setModalOpen(true);
                  }}
                />
                <ConfigRemoveButton
                  disabled={deletingId === preset.id}
                  onClick={() => setConfirmRemove(preset)}
                />
              </>
            }
          >
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-medium text-heading">{preset.description}</p>
              {!preset.enabled ? (
                <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-secondary">
                  Off
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-faint">
              <PresetProviderIcon preset={preset} configById={configById} />
              <span>
                {formatAgentSdkDisplayName(preset.agent_sdk)} · {preset.model}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-secondary">{formatEnabledModes(preset)}</p>
          </ConfigListItem>
        ))}
      </ConfigList>
    );
  }

  return (
    <SettingsSection
      title="Preset models"
      description="Favorite agent configuration, model, and parameters with a short description. Agents pass these by id when Agent-created sessions and subagents allows presets. Toggle a preset on or off and choose whether agents may use it for subagents and/or new sessions."
      headerAside={
        <ConfigAddButton
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
          disabled={configsLoading || !configOptions.length}
        >
          Add preset
        </ConfigAddButton>
      }
    >
      {listContent}
      <PresetFormModal
        open={modalOpen}
        preset={editing}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onSaved={invalidatePresets}
      />
      {confirmRemove ? (
        <Modal maxWidth="max-w-md" padding="p-5">
          <ModalHeader
            title="Remove preset model?"
            onClose={() => !deletingId && setConfirmRemove(null)}
            disabled={deletingId !== null}
          />
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Remove <strong className={TEXT_PRIMARY}>{confirmRemove.description}</strong>?
          </p>
          <ModalActions className="flex justify-end gap-2 mt-4">
            <button
              type="button"
              onClick={() => setConfirmRemove(null)}
              disabled={deletingId !== null}
              className={GHOST_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              disabled={deletingId !== null}
              className={DANGER_BUTTON_CLASS}
            >
              {deletingId !== null ? 'Removing…' : 'Remove'}
            </button>
          </ModalActions>
        </Modal>
      ) : null}
    </SettingsSection>
  );
}
