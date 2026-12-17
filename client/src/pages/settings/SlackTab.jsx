import { useState, useEffect, useCallback, useId, useRef } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink } from 'lucide-react';
import { toastError } from '../../utils/toastError.jsx';
import { slackService } from '../../feathers.js';
import MaskedSecretInput from '../../components/MaskedSecretInput.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import Field from '../../components/Field.jsx';
import Alert from '../../components/Alert.jsx';
import { LoadingState } from '../../components/Spinner.jsx';
import TextInput from '../../components/TextInput.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
  TestConnectionButton,
} from '../../components/ConfigActionButtons.jsx';
import {
  GHOST_BUTTON_CLASS,
  NEUTRAL_BUTTON_CLASS,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';
import ConfirmModal from '../../components/ConfirmModal.jsx';
import { TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import { useGetRepos } from '../../hooks/useGetRepos.js';
import {
  DEFAULT_SLACK_APP_NAME,
  buildSlackCreateAppUrl,
  buildSlackManifestYaml,
} from '@baguette/shared/slack-manifest.js';

// The API never returns stored secrets; a set one is shown as dots.
const SECRET_PLACEHOLDER = '••••••••••';

const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

function SlackTestResultBanner({ identity }) {
  if (!identity) return null;
  const missingScopes = identity.missing_scopes ?? [];
  const socketFailed = identity.socket_mode_configured && identity.socket_mode_ok === false;
  const hasWarnings = missingScopes.length > 0 || socketFailed;

  return (
    <div
      className={`rounded-lg border px-3 py-2 text-xs space-y-1 ${
        hasWarnings
          ? 'border-warning/40 bg-warning/5 text-warning'
          : 'border-success/40 text-success'
      }`}
    >
      <div className="flex items-center gap-1.5">
        {hasWarnings ? (
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden />
        )}
        <span>
          Connected to {identity.team} as @{identity.user}
          {identity.socket_mode_ok === true ? ' · Socket Mode OK' : ''}
        </span>
      </div>
      {missingScopes.length > 0 ? (
        <p className="text-fg-muted pl-5">
          Missing bot scopes: <code className="text-warning">{missingScopes.join(', ')}</code>. Add
          them under <span className="text-secondary">OAuth &amp; Permissions</span> and reinstall
          the app.
        </p>
      ) : null}
      {socketFailed ? (
        <p className="text-fg-muted pl-5">
          Socket Mode token check failed: {identity.socket_mode_error}
        </p>
      ) : null}
      {identity.socket_mode_configured === false ? (
        <p className="text-faint pl-5">
          No Socket Mode app token (<code>xapp-…</code>) saved — incoming @mentions and DMs require
          Socket Mode.
        </p>
      ) : null}
    </div>
  );
}

function SlackAppModal({ app, onClose, onSaved }) {
  const nameId = useId();
  const appTokenId = useId();
  const botTokenId = useId();
  const isEdit = Boolean(app?.id);
  const [name, setName] = useState(app?.name ?? DEFAULT_SLACK_APP_NAME);
  const [newToken, setNewToken] = useState('');
  const [newAppToken, setNewAppToken] = useState('');
  const [tokenPatch, setTokenPatch] = useState(undefined);
  const [appTokenPatch, setAppTokenPatch] = useState(undefined);
  const [repoIds, setRepoIds] = useState(app?.allowed_repo_ids ?? []);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const { repos } = useGetRepos();
  const [identity, setIdentity] = useState(null);

  const dirtyEdit =
    isEdit &&
    (name.trim() !== app.name ||
      tokenPatch !== undefined ||
      appTokenPatch !== undefined ||
      !sameIds(repoIds, app.allowed_repo_ids ?? []));

  const canSave = isEdit
    ? Boolean(name.trim()) && dirtyEdit
    : Boolean(name.trim() && newToken.trim());

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    try {
      if (isEdit) {
        const payload = { name: name.trim(), allowed_repo_ids: repoIds };
        if (tokenPatch !== undefined) payload.bot_token = tokenPatch;
        if (appTokenPatch !== undefined) payload.app_token = appTokenPatch;
        await slackService.patch(app.id, payload);
        toast.success(`Saved ${name.trim()}`);
      } else {
        const payload = { name: name.trim(), bot_token: newToken.trim() };
        if (newAppToken.trim()) payload.app_token = newAppToken.trim();
        await slackService.create(payload);
        toast.success('Slack app added');
      }
      onSaved();
      onClose();
    } catch (err) {
      toastError(isEdit ? 'Failed to save Slack app' : 'Failed to add Slack app', err);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!app?.id) return;
    setTesting(true);
    try {
      const result = await slackService.test(app.id);
      setIdentity(result);
      if (result.missing_scopes?.length || result.socket_mode_ok === false) {
        toast(`Connected to ${result.team} as @${result.user} (with warnings)`, { icon: '⚠️' });
      } else {
        toast.success(`Connected to ${result.team} as @${result.user}`);
      }
    } catch (err) {
      setIdentity(null);
      toastError('Slack connection test failed', err);
    } finally {
      setTesting(false);
    }
  };

  let submitLabel = 'Add';
  if (saving) submitLabel = isEdit ? 'Saving…' : 'Adding…';
  else if (isEdit) submitLabel = 'Save';

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader
        title={isEdit ? 'Edit Slack app' : 'Add Slack app'}
        onClose={onClose}
        disabled={saving}
      />
      <form onSubmit={handleSubmit}>
        {!isEdit ? (
          <div className="mb-4 rounded-lg border border-line bg-surface-muted/40 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-heading">
                Quick setup (Socket Mode manifest)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard
                      ?.writeText(buildSlackManifestYaml(name))
                      .then(() => toast.success('Slack app manifest copied'))
                      .catch((err) => toastError('Failed to copy manifest', err));
                  }}
                  className={`${GHOST_BUTTON_CLASS} inline-flex items-center gap-1 text-xs`}
                >
                  <Copy className="w-3 h-3" aria-hidden />
                  Copy YAML
                </button>
                <a
                  href={buildSlackCreateAppUrl(name)}
                  target="_blank"
                  rel="noreferrer"
                  className={`${PRIMARY_BUTTON_SIZED} inline-flex items-center gap-1 text-xs`}
                >
                  Create Slack App
                  <ExternalLink className="w-3 h-3" aria-hidden />
                </a>
              </div>
            </div>
            <ol className="list-decimal list-inside text-xs text-faint space-y-0.5">
              <li>
                Click <span className="text-fg-muted">Create Slack App</span> →{' '}
                <span className="text-fg-muted">Create</span> (pre-fills scopes, events &amp; Socket
                Mode).
              </li>
              <li>
                Under <span className="text-fg-muted">Basic Information → App-Level Tokens</span>,
                generate a token with <code className="text-fg-muted">connections:write</code> (
                <code>xapp-…</code>).
              </li>
              <li>
                Click <span className="text-fg-muted">Install to Workspace</span> and copy the{' '}
                <span className="text-fg-muted">Bot User OAuth Token</span> (<code>xoxb-…</code>).
              </li>
            </ol>
          </div>
        ) : null}

        <Field
          label="Name"
          htmlFor={nameId}
          hint="How agents refer to this app in SlackPostMessage."
        >
          <TextInput
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="baguette"
            autoFocus
          />
        </Field>

        <Field
          label="App-level token (Socket Mode)"
          htmlFor={appTokenId}
          hint="Starts with xapp-. With it, Baguette connects to Slack itself: no public URL, Request URL or Signing secret needed."
        >
          {isEdit ? (
            <MaskedSecretInput
              id={appTokenId}
              maskedValue={app.has_app_token ? SECRET_PLACEHOLDER : ''}
              placeholder="xapp-…"
              onChange={(value, dirtyToken) => setAppTokenPatch(dirtyToken ? value : undefined)}
            />
          ) : (
            <TextInput
              id={appTokenId}
              type="password"
              value={newAppToken}
              onChange={(e) => setNewAppToken(e.target.value)}
              placeholder="xapp-…"
              autoComplete="off"
              className="font-mono"
            />
          )}
        </Field>

        <Field
          label="Bot user OAuth token"
          htmlFor={botTokenId}
          hint="Slack app → OAuth & Permissions → Bot User OAuth Token (starts with xoxb-)."
        >
          {isEdit ? (
            <MaskedSecretInput
              id={botTokenId}
              maskedValue={app.has_bot_token ? SECRET_PLACEHOLDER : ''}
              placeholder="xoxb-…"
              onChange={(value, dirtyToken) => setTokenPatch(dirtyToken ? value : undefined)}
            />
          ) : (
            <TextInput
              id={botTokenId}
              type="password"
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
              placeholder="xoxb-…"
              autoComplete="off"
              className="font-mono"
            />
          )}
        </Field>

        {isEdit ? (
          <Field
            asFieldset
            label="Repositories"
            hint="The repositories this app's Slack global sessions may start sessions in. Leave all unchecked to allow every repository."
          >
            <div className="max-h-40 overflow-y-auto space-y-1">
              {repos.map((repo) => (
                <label key={repo.id} className="flex items-center gap-2 text-sm text-secondary">
                  <input
                    type="checkbox"
                    checked={repoIds.includes(repo.id)}
                    onChange={(e) =>
                      setRepoIds((ids) =>
                        e.target.checked ? [...ids, repo.id] : ids.filter((id) => id !== repo.id)
                      )
                    }
                  />
                  {repo.full_name}
                </label>
              ))}
            </div>
          </Field>
        ) : null}

        <SlackTestResultBanner identity={identity} />

        <ModalActions className="flex flex-wrap items-center justify-between gap-2 mt-6">
          {isEdit ? (
            <TestConnectionButton size="md" testing={testing} onClick={handleTest} />
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className={GHOST_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button type="submit" disabled={saving || !canSave} className={PRIMARY_BUTTON_SIZED}>
              {submitLabel}
            </button>
          </div>
        </ModalActions>
      </form>
    </Modal>
  );
}

export function SlackTab() {
  const [apps, setApps] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [removingId, setRemovingId] = useState(null);
  const [testingId, setTestingId] = useState(null);
  const [identityById, setIdentityById] = useState({});
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = requestId.current + 1;
    requestId.current = id;
    setLoading(true);
    setLoadError(null);
    slackService
      .find()
      .then((d) => {
        if (requestId.current !== id) return;
        setApps(Array.isArray(d) ? d : d.data);
        setLoadError(null);
      })
      .catch((err) => {
        if (requestId.current !== id) return;
        setLoadError(err);
        toastError('Failed to load Slack apps', err);
      })
      .finally(() => {
        if (requestId.current !== id) return;
        setLoading(false);
      });
  }, []);

  useEffect(load, [load]);

  const handleTest = async (app) => {
    setTestingId(app.id);
    try {
      const result = await slackService.test(app.id);
      setIdentityById((prev) => ({ ...prev, [app.id]: result }));
      if (result.missing_scopes?.length || result.socket_mode_ok === false) {
        toast(`Connected to ${result.team} as @${result.user} (with warnings)`, { icon: '⚠️' });
      } else {
        toast.success(`Connected to ${result.team} as @${result.user}`);
      }
    } catch (err) {
      setIdentityById((prev) => ({ ...prev, [app.id]: null }));
      toastError('Slack connection test failed', err);
    } finally {
      setTestingId(null);
    }
  };

  const handleRemoveConfirm = async () => {
    if (!confirmRemove) return;
    setRemovingId(confirmRemove.id);
    try {
      await slackService.remove(confirmRemove.id);
      toast.success(`Removed ${confirmRemove.name}`);
      setConfirmRemove(null);
      load();
    } catch (err) {
      toastError('Failed to remove Slack app', err);
    } finally {
      setRemovingId(null);
    }
  };

  if (apps == null && loadError && !loading) {
    return (
      <Alert variant="danger" className="text-center">
        <p>Failed to load Slack apps.</p>
        <button type="button" onClick={load} className={`${NEUTRAL_BUTTON_CLASS} mt-3`}>
          Retry
        </button>
      </Alert>
    );
  }

  if (apps == null) {
    return <LoadingState />;
  }

  return (
    <div>
      <SettingsTabHeader title="Slack">
        Connect Slack apps so people can talk to their Baguette global session from Slack — tag the
        bot in a channel, or send it a direct message (each person links their own Baguette account
        the first time). Agents can post updates. Instance-wide — available to every session once at
        least one app is saved.
      </SettingsTabHeader>
      <SettingsSection
        title="Apps"
        headerAside={
          <ConfigAddButton
            onClick={() => {
              setEditingApp(null);
              setModalOpen(true);
            }}
          >
            Add Slack app
          </ConfigAddButton>
        }
      >
        {apps.length === 0 ? (
          <ConfigListEmpty>No Slack apps configured.</ConfigListEmpty>
        ) : (
          <ConfigList>
            {apps.map((app) => {
              const identity = identityById[app.id];
              return (
                <ConfigListItem
                  key={app.id}
                  actions={
                    <>
                      <TestConnectionButton
                        size="sm"
                        label="Test"
                        testing={testingId === app.id}
                        disabled={removingId === app.id}
                        onClick={() => handleTest(app)}
                      />
                      <ConfigEditButton
                        onClick={() => {
                          setEditingApp(app);
                          setModalOpen(true);
                        }}
                      />
                      <ConfigRemoveButton
                        disabled={removingId !== null}
                        onClick={() => setConfirmRemove(app)}
                      />
                    </>
                  }
                  footer={<SlackTestResultBanner identity={identity} />}
                >
                  <div className="text-sm font-medium text-heading truncate">{app.name}</div>
                  {app.installed && (
                    <div className="text-xs text-faint truncate mt-0.5">
                      Installed in {app.team_name || app.team_id}
                    </div>
                  )}
                  {!app.installed && app.has_bot_token && (
                    <div className="text-xs text-faint font-mono truncate mt-0.5">
                      {SECRET_PLACEHOLDER}
                    </div>
                  )}
                </ConfigListItem>
              );
            })}
          </ConfigList>
        )}
      </SettingsSection>

      {modalOpen ? (
        <SlackAppModal
          app={editingApp}
          onClose={() => {
            setModalOpen(false);
            setEditingApp(null);
          }}
          onSaved={load}
        />
      ) : null}

      {confirmRemove ? (
        <ConfirmModal
          title="Remove Slack app?"
          confirmLabel={removingId !== null ? 'Removing…' : 'Remove'}
          variant="danger"
          loading={removingId !== null}
          onConfirm={() => void handleRemoveConfirm()}
          onCancel={() => setConfirmRemove(null)}
        >
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Remove <strong className={TEXT_PRIMARY}>{confirmRemove.name}</strong>? Agents will no
            longer be able to post messages using this Slack app.
          </p>
        </ConfirmModal>
      ) : null}
    </div>
  );
}
