import { useId } from 'react';
import { Link } from 'react-router-dom';
import AgentMessageComposer from '../AgentMessageComposer.jsx';
import FileAttachmentPicker from '../FileAttachmentPicker.jsx';
import ComposerPrimaryMenuAddon from '../ComposerPrimaryMenuAddon.jsx';
import { DROPDOWN_PANEL_CLASS, INLINE_SECONDARY_LINK_CLASS } from '../../utils/ui.js';
import { isMobile } from '../../utils/isMobile.js';

/** How a one-shot session starts (Start button); menu picks mode without submitting. */
const SESSION_START_MODES = [
  {
    id: 'new-branch',
    label: 'New branch',
    subtitle: 'on a new branch',
    hint: 'Branches out of the selected branch, which creates a new PR.',
    createNewBranch: true,
    repoOnly: false,
  },
  {
    id: 'same-branch',
    label: 'Same branch',
    subtitle: 'on the same branch',
    hint: 'Work on the selected branch without creating a new one.',
    createNewBranch: false,
    repoOnly: true,
  },
];

export function sessionStartModeById(id) {
  return SESSION_START_MODES.find((mode) => mode.id === id) ?? SESSION_START_MODES[0];
}

function promptPlaceholder(isLoop, isGlobal) {
  if (isLoop) return 'Describe what the agent should do on every run...';
  if (isGlobal) {
    return 'Ask the agent what you want to build or plan. Leave empty to just open a session.';
  }
  return 'Ask the agent what you want to build or plan. Leave empty to just open a session on the selected branch.';
}

function promptSubmitLabel(isLoop, editingLoop, loading) {
  if (isLoop) {
    if (editingLoop) return 'Save';
    return 'Create';
  }
  if (loading) return 'Creating...';
  return 'Start';
}

export default function BuilderPromptComposer({
  isLoop,
  isGlobal,
  singleSession,
  isBelowMd,
  initialPrompt,
  setInitialPrompt,
  onSubmit,
  loading,
  configsLoading,
  hasAgentConfig,
  editingLoop,
  agentConfigId,
  selectedConfig,
  agentSdk,
  model,
  modelParamsJson,
  autoPush,
  models,
  cursorModelPrefs,
  setCursorModelPref,
  onModelChange,
  setAutoPush,
  localRepo,
  agentConfigOptions,
  setAgentConfigId,
  modelsStale,
  canSubmit,
  activeSessionStartMode,
  sessionStartMode,
  setSessionStartMode,
  files,
  onAddFiles,
  onRemoveFile,
  fileError,
}) {
  const recurringPromptId = useId();
  const placeholder = promptPlaceholder(isLoop, isGlobal);
  const renderComposer = (attachButton = null) => (
    <AgentMessageComposer
      skipColumn
      formClassName=""
      resizable
      rows={isBelowMd ? 3 : 1}
      fitPlaceholderWhenEmpty={isBelowMd}
      value={initialPrompt}
      onChange={setInitialPrompt}
      onSubmit={onSubmit}
      placeholder={placeholder}
      disabled={!configsLoading && !hasAgentConfig}
      sending={loading}
      agentConfigKey={agentConfigId || selectedConfig?.key || agentSdk}
      model={model || null}
      params={modelParamsJson}
      autoPush={autoPush}
      models={models}
      cursorModelPrefs={cursorModelPrefs}
      onCursorModelPrefChange={setCursorModelPref}
      onModelChange={onModelChange}
      onAutoPushChange={setAutoPush}
      autoPushDisabled={localRepo}
      showAutoPushParam={!isGlobal}
      agentConfigOptions={agentConfigOptions}
      onAgentConfigChange={setAgentConfigId}
      configsLoading={configsLoading}
      modelsLoading={modelsStale && !models.length}
      canSend={canSubmit}
      submitDisabled={!canSubmit}
      submitLabel={promptSubmitLabel(isLoop, editingLoop, loading)}
      textareaId={recurringPromptId}
      showSubmitButton={!isLoop}
      submitSubtitle={!isLoop ? activeSessionStartMode.subtitle : undefined}
      sendAddon={
        !isLoop ? (
          <ComposerPrimaryMenuAddon
            disabled={loading}
            title="Start mode"
            panelClassName={`w-64 ${DROPDOWN_PANEL_CLASS} overflow-hidden py-1`}
            items={SESSION_START_MODES.filter((mode) => !mode.repoOnly || !isGlobal).map(
              (mode) => ({
                label: mode.label,
                hint: mode.hint,
                selected: mode.id === sessionStartMode,
                onSelect: () => setSessionStartMode(mode.id),
              })
            )}
          />
        ) : undefined
      }
      toolbarExtra={attachButton}
      autoFocus={!isMobile()}
    />
  );

  return (
    <div>
      {isLoop && singleSession && (
        <label
          htmlFor={recurringPromptId}
          className="block text-sm font-medium text-secondary mb-1"
        >
          Recurring prompt
        </label>
      )}
      {!isLoop && (
        <div className="flex flex-wrap items-baseline justify-end gap-2 mb-1">
          <Link
            to="/settings?tab=prompts#settings-prompt-builder"
            target="_blank"
            rel="noopener noreferrer"
            className={INLINE_SECONDARY_LINK_CLASS}
          >
            Configure the system prompt
          </Link>
        </div>
      )}
      {/* Attachments are a one-off input for a single run, so a loop takes the prompt alone. */}
      {isLoop ? (
        renderComposer()
      ) : (
        <FileAttachmentPicker
          files={files}
          onAdd={onAddFiles}
          onRemove={onRemoveFile}
          error={fileError}
        >
          {({ attachButton }) => renderComposer(attachButton)}
        </FileAttachmentPicker>
      )}
    </div>
  );
}
