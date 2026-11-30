import { useState } from 'react';
import { agentConfigsService } from '../../feathers.js';
import { useAgentConfigs } from '../../hooks/useAgentConfigs.js';
import { toastError } from '../../utils/toastError.jsx';
import { parseAgentDefaultModelJson } from '@baguette/shared/agent-default-model.js';
import AgentConfigLogo from '../../components/AgentConfigLogo.jsx';
import AgentConfigModal from './AgentConfigModal.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import { SettingsSection } from '../../components/SettingsSection.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
} from '../../components/ConfigActionButtons.jsx';
import { DANGER_BUTTON_CLASS, GHOST_BUTTON_CLASS } from '../../utils/buttonStyles.js';
import {
  TEXT_FAINT,
  TEXT_HEADING,
  TEXT_MUTED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '../../utils/ui.js';

function defaultModelLabel(config) {
  return parseAgentDefaultModelJson(config?.default_model).model;
}

export default function AgentConfigsList({ sectionTitle = null, sectionDescription = null }) {
  const { configs, loading, reload } = useAgentConfigs();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const openCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (config) => {
    setEditing(config);
    setModalOpen(true);
  };

  const finishDeleteUi = (deletedId) => {
    if (editing?.id === deletedId) {
      setModalOpen(false);
      setEditing(null);
    }
    setConfirmDelete(null);
  };

  const handleDeleteConfirm = async () => {
    if (!confirmDelete) return;
    setDeletingId(confirmDelete.id);
    try {
      await agentConfigsService.remove(confirmDelete.id);
      finishDeleteUi(confirmDelete.id);
      await reload();
    } catch (err) {
      toastError('Failed to delete agent configuration', err);
    } finally {
      setDeletingId(null);
    }
  };

  const addButton = <ConfigAddButton onClick={openCreate}>Add configuration</ConfigAddButton>;

  const modal = modalOpen ? (
    <AgentConfigModal
      onClose={() => setModalOpen(false)}
      config={editing}
      onSaved={() => reload()}
      onConfigUpdated={(updated) => {
        setEditing(updated);
        reload();
      }}
      onDelete={editing?.id ? () => setConfirmDelete(editing) : undefined}
    />
  ) : null;

  const confirmModal = confirmDelete ? (
    <Modal maxWidth="max-w-md" padding="p-5">
      <ModalHeader
        title="Delete agent configuration?"
        onClose={() => !deletingId && setConfirmDelete(null)}
        disabled={deletingId !== null}
      />
      <p className={`${TEXT_MUTED} text-sm mb-4`}>
        Remove <strong className={TEXT_PRIMARY}>{confirmDelete.label}</strong>? Sessions and
        defaults that still reference it will fail until you pick another configuration.
      </p>
      <ModalActions className="flex justify-end gap-2 mt-4">
        <button
          type="button"
          onClick={() => setConfirmDelete(null)}
          disabled={deletingId !== null}
          className={GHOST_BUTTON_CLASS}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void handleDeleteConfirm()}
          disabled={deletingId !== null}
          className={DANGER_BUTTON_CLASS}
        >
          {deletingId !== null ? 'Deleting…' : 'Delete'}
        </button>
      </ModalActions>
    </Modal>
  ) : null;

  let listContent;
  if (loading && !configs.length) {
    listContent = <p className={`text-sm ${TEXT_FAINT}`}>Loading agent configurations…</p>;
  } else if (configs.length === 0) {
    listContent = (
      <ConfigListEmpty>
        No configurations yet. Add one to run Claude, Cursor, Pi, or Antigravity agents.
      </ConfigListEmpty>
    );
  } else {
    listContent = (
      <ConfigList>
        {configs.map((c) => {
          const model = defaultModelLabel(c);
          return (
            <ConfigListItem
              key={c.id}
              leading={
                <div
                  className="flex shrink-0 items-center justify-center rounded-md border border-strong bg-control p-2"
                  aria-hidden
                >
                  <AgentConfigLogo sdk={c.sdk} logo={c.logo ?? null} className="w-6 h-6" />
                </div>
              }
              actions={
                <>
                  <ConfigEditButton onClick={() => openEdit(c)} />
                  <ConfigRemoveButton
                    disabled={deletingId !== null}
                    onClick={() => setConfirmDelete(c)}
                  />
                </>
              }
            >
              <div className={`text-sm font-medium ${TEXT_HEADING} truncate`}>{c.label}</div>
              <div
                className={`mt-0.5 flex flex-wrap sm:flex-nowrap sm:items-center gap-x-3 gap-y-1 text-xs min-w-0 ${TEXT_FAINT}`}
              >
                <span className="capitalize shrink-0">{c.sdk}</span>
                <span className="flex min-w-0 max-w-full items-center gap-1.5">
                  <span className="shrink-0">Default model</span>
                  <span
                    className={`truncate min-w-0 ${model ? TEXT_SECONDARY : ''}`}
                    title={model || undefined}
                  >
                    {model || '—'}
                  </span>
                </span>
              </div>
            </ConfigListItem>
          );
        })}
      </ConfigList>
    );
  }

  if (sectionTitle) {
    return (
      <SettingsSection
        title={sectionTitle}
        description={sectionDescription}
        headerAside={addButton}
      >
        {listContent}
        {modal}
        {confirmModal}
      </SettingsSection>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">{addButton}</div>
      {listContent}
      {modal}
      {confirmModal}
    </div>
  );
}
