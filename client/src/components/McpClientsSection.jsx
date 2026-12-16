import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { mcpClientsService } from '../feathers.js';
import { mcpClientKeys } from '../queries/keys.js';
import { useMcpClients } from '../hooks/useMcpClients.js';
import { useRepoContext } from '../context/RepoContext.jsx';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSection } from './SettingsSection.jsx';
import ConnectedReposPicker from './settings/ConnectedReposPicker.jsx';
import Toggle from './Toggle.jsx';
import TextInput from './TextInput.jsx';
import Modal, { ModalActions, ModalHeader } from './Modal.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from './ConfigList.jsx';
import { ConfigAddButton, ConfigEditButton, ConfigRemoveButton } from './ConfigActionButtons.jsx';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';

function RevealedToken({ token, endpoint }) {
  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(token);
    } catch (err) {
      toastError('Failed to copy token', err);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-warning bg-soft-accent/30 border border-warning/50 rounded-lg px-3 py-2">
        Copy this token now. It is shown only once; regenerating discards the previous token.
      </p>
      {endpoint ? (
        <p className="text-xs text-fg-muted">
          Endpoint: <code className="text-secondary">{endpoint}</code>
        </p>
      ) : null}
      <div className="flex gap-2 items-start">
        <code className="flex-1 text-xs bg-control border border-strong rounded-lg px-3 py-2 text-heading break-all">
          {token}
        </code>
        <button
          type="button"
          onClick={copyToken}
          className="shrink-0 text-xs bg-control-hover hover:bg-track text-fg px-3 py-2 rounded-lg"
        >
          Copy
        </button>
      </div>
      <p className="text-xs text-faint">
        Use header <code className="text-fg-muted">Authorization: Bearer &lt;token&gt;</code>
      </p>
    </div>
  );
}

function clientPayload({ label, repoMode, selectedRepoIds, readOnly }) {
  return {
    label: label.trim(),
    allowed_repo_ids: repoMode === 'selected' ? selectedRepoIds : null,
    read_only: readOnly,
  };
}

function McpClientForm({ initial, onClose, onSaved }) {
  const editing = initial?.id != null;
  const [label, setLabel] = useState(initial?.label || '');
  const [repoMode, setRepoMode] = useState(
    Array.isArray(initial?.allowed_repo_ids) ? 'selected' : 'all'
  );
  const [selectedRepoIds, setSelectedRepoIds] = useState(
    Array.isArray(initial?.allowed_repo_ids) ? initial.allowed_repo_ids : []
  );
  const [readOnly, setReadOnly] = useState(!!initial?.read_only);
  const [saving, setSaving] = useState(false);
  const { repos = [] } = useRepoContext() ?? {};

  const toggleRepoId = (repoId) => {
    setSelectedRepoIds((prev) =>
      prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [...prev, repoId]
    );
  };

  const handleSave = async () => {
    if (!label.trim()) return;
    if (repoMode === 'selected' && selectedRepoIds.length === 0) {
      toastError(
        'Select at least one repository',
        new Error('Choose at least one repository or switch to "All linked repositories".')
      );
      return;
    }
    setSaving(true);
    try {
      const payload = clientPayload({ label, repoMode, selectedRepoIds, readOnly });
      let result;
      if (editing) {
        result = await mcpClientsService.patch(initial.id, payload);
      } else {
        result = await mcpClientsService.create(payload);
      }
      onSaved(result);
    } catch (err) {
      toastError(editing ? 'Failed to update MCP client' : 'Failed to add MCP client', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal maxWidth="max-w-lg" panelClassName="w-full">
      <ModalHeader title={editing ? 'Edit MCP client' : 'Add MCP client'} onClose={onClose} />
      <div className="space-y-4">
        <label className="block text-sm">
          <span className="text-secondary">Name</span>
          <TextInput
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Cursor"
            className="mt-1"
            autoFocus
          />
          <span className="mt-1 block text-xs text-faint">
            Shown in chat when this client posts a message.
          </span>
        </label>

        <ConnectedReposPicker
          radioName={editing ? `mcp-client-repos-${initial.id}` : 'mcp-client-repos-new'}
          mode={repoMode}
          onModeChange={setRepoMode}
          selectedRepoIds={selectedRepoIds}
          onToggleRepoId={toggleRepoId}
          repos={repos}
          title="Connected repositories"
          description="Restrict which repositories this client can list, inspect, or create sessions in."
        />

        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-secondary">Read only</p>
            <p className="text-xs text-faint mt-0.5">
              List and inspect sessions, repos, and loops. Cannot create sessions, send messages, or
              change skills, loops, or pricing.
            </p>
          </div>
          <Toggle
            checked={readOnly}
            onChange={() => setReadOnly((v) => !v)}
            label="Read only"
            size="md"
          />
        </div>
      </div>
      <ModalActions>
        <button type="button" onClick={onClose} className={GHOST_BUTTON_CLASS}>
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !label.trim()}
          className={PRIMARY_BUTTON_SIZED}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </ModalActions>
    </Modal>
  );
}

function repoSummary(client) {
  if (client.allowed_repo_ids == null) return 'All linked repositories';
  const n = client.allowed_repo_ids.length;
  return n === 1 ? '1 repository' : `${n} repositories`;
}

export default function McpClientsSection() {
  const queryClient = useQueryClient();
  const { clients, loading } = useMcpClients();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [revealed, setRevealed] = useState(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: mcpClientKeys.all });

  const handleSaved = (result) => {
    if (result?.token) {
      setRevealed({ id: result.id, token: result.token, endpoint: result.endpoint });
    }
    setAdding(false);
    setEditing(null);
    invalidate();
  };

  const handleGenerate = async (client) => {
    setBusyId(client.id);
    try {
      const result = await mcpClientsService.generateToken({ id: client.id });
      setRevealed({ id: client.id, token: result.token, endpoint: result.endpoint });
      await invalidate();
    } catch (err) {
      toastError('Failed to generate MCP token', err);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!confirmRemove) return;
    setBusyId(confirmRemove.id);
    try {
      await mcpClientsService.remove(confirmRemove.id);
      if (revealed?.id === confirmRemove.id) setRevealed(null);
      setConfirmRemove(null);
      await invalidate();
    } catch (err) {
      toastError('Failed to delete MCP client', err);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SettingsSection
      title="MCP clients"
      description="Inbound access: let Cursor, Claude Desktop, and other MCP clients call this Baguette account over HTTP. Each client has its own token, repository scope, and optional read-only mode."
      headerAside={<ConfigAddButton onClick={() => setAdding(true)}>Add client</ConfigAddButton>}
    >
      {loading ? <p className="text-sm text-faint">Loading…</p> : null}
      {!loading && clients.length === 0 ? (
        <ConfigListEmpty>No MCP clients yet. Add a client to generate a token.</ConfigListEmpty>
      ) : null}
      {!loading && clients.length > 0 ? (
        <ConfigList>
          {clients.map((client) => {
            const isBusy = busyId === client.id;
            const showToken = revealed?.id === client.id ? revealed : null;
            return (
              <ConfigListItem
                key={client.id}
                actions={
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleGenerate(client)}
                      className="text-xs bg-control-hover hover:bg-track text-fg px-2.5 py-1.5 rounded-md disabled:opacity-50"
                    >
                      {client.token_configured ? 'Regenerate token' : 'Generate token'}
                    </button>
                    <ConfigEditButton onClick={() => setEditing(client)} />
                    <ConfigRemoveButton
                      disabled={isBusy}
                      onClick={() => setConfirmRemove(client)}
                    />
                  </>
                }
              >
                <div className="flex items-center gap-2 min-w-0">
                  <p className="text-sm font-medium text-heading truncate">{client.label}</p>
                  {client.read_only ? (
                    <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-secondary">
                      Read only
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-faint mt-0.5">
                  {repoSummary(client)}
                  {client.endpoint ? (
                    <>
                      {' '}
                      · <code className="text-fg-muted">{client.endpoint}</code>
                    </>
                  ) : null}
                </p>
                {showToken ? (
                  <div className="mt-2">
                    <RevealedToken token={showToken.token} endpoint={showToken.endpoint} />
                  </div>
                ) : (
                  <p className="text-xs text-faint mt-1">
                    {client.token_configured
                      ? 'Token configured — generate again to see a new value.'
                      : 'No token yet.'}
                  </p>
                )}
              </ConfigListItem>
            );
          })}
        </ConfigList>
      ) : null}

      {adding ? <McpClientForm onClose={() => setAdding(false)} onSaved={handleSaved} /> : null}
      {editing ? (
        <McpClientForm initial={editing} onClose={() => setEditing(null)} onSaved={handleSaved} />
      ) : null}
      {confirmRemove ? (
        <Modal>
          <ModalHeader title="Remove MCP client?" onClose={() => setConfirmRemove(null)} />
          <p className="text-sm text-secondary">
            This revokes the token for{' '}
            <strong className="text-heading">{confirmRemove.label}</strong> and disconnects that
            client.
          </p>
          <ModalActions>
            <button
              type="button"
              onClick={() => setConfirmRemove(null)}
              className={GHOST_BUTTON_CLASS}
            >
              Cancel
            </button>
            <ConfigRemoveButton size="md" onClick={handleDeleteConfirm} busy={busyId != null}>
              Remove
            </ConfigRemoveButton>
          </ModalActions>
        </Modal>
      ) : null}
    </SettingsSection>
  );
}
