import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle, Copy, Check } from 'lucide-react';
import { integrationsService } from '../../feathers.js';
import { integrationKeys } from '../../queries/keys.js';
import { useIntegrationsContext } from '../../context/IntegrationsContext.jsx';
import { toastError } from '../../utils/toastError.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import TextInput from '../../components/TextInput.jsx';
import Toggle from '../../components/Toggle.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import TelegramIcon from '../../components/svg/TelegramIcon.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigActionButton,
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
  TestConnectionButton,
} from '../../components/ConfigActionButtons.jsx';
import {
  DANGER_BUTTON_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';
import { TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';

const BOTFATHER_COMMANDS = [
  'archive - Archive session and close topic thread',
  'status - Check status of current session',
  'stop - Stop active builder turn',
  'id - Show session and topic IDs',
].join('\n');

function AdminTelegramBotModal({ initial, onClose, onSaved }) {
  const isEditing = Boolean(initial?.id);
  const [name, setName] = useState(initial?.name || '');
  const [token, setToken] = useState('');
  const [enabled, setEnabled] = useState(initial ? Boolean(initial.enabled) : true);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      toastError('Bot name is required', new Error('Enter a name for this Telegram bot.'));
      return;
    }
    if (!isEditing && !token.trim()) {
      toastError('Bot token is required', new Error('Paste your bot token from @BotFather.'));
      return;
    }

    setSaving(true);
    try {
      let saved;
      if (isEditing) {
        const patch = {
          name: trimmedName,
          enabled,
        };
        if (token.trim()) {
          patch.token = token.trim();
        }
        saved = await integrationsService.patch(initial.id, patch);
      } else {
        saved = await integrationsService.create({
          type: 'telegram',
          name: trimmedName,
          token: token.trim(),
          enabled,
        });
      }
      onSaved(saved);
    } catch (err) {
      toastError(isEditing ? 'Failed to update Telegram bot' : 'Failed to add Telegram bot', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader
        title={isEditing ? 'Edit Telegram bot' : 'Add Telegram bot'}
        icon={TelegramIcon}
        onClose={onClose}
        disabled={saving}
      />
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="admin-telegram-name"
            className="block text-sm font-medium text-secondary mb-1"
          >
            Bot name
          </label>
          <TextInput
            id="admin-telegram-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Baguette Bot"
            required
            autoFocus
          />
          <p className="mt-1 text-xs text-faint">
            Shown in the sidebar filter, session header, and user Settings → Integrations.
          </p>
        </div>

        <div>
          <label
            htmlFor="admin-telegram-token"
            className="block text-sm font-medium text-secondary mb-1"
          >
            Bot token
          </label>
          <TextInput
            id="admin-telegram-token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={
              isEditing
                ? `${initial.token_masked || 'Stored'} (leave blank to keep)`
                : '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11'
            }
            className="font-mono"
            autoComplete="off"
          />
          <p className="mt-1 text-xs text-faint">
            From @BotFather. Stored encrypted on the server and never exposed to non-admin users.
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <Toggle checked={enabled} onChange={setEnabled} label="Enabled" />
        </div>

        <ModalActions className="flex justify-end gap-2 mt-6">
          <button type="button" onClick={onClose} disabled={saving} className={GHOST_BUTTON_CLASS}>
            Cancel
          </button>
          <button type="submit" disabled={saving} className={PRIMARY_BUTTON_SIZED}>
            {saving ? 'Saving…' : isEditing ? 'Save' : 'Add bot'}
          </button>
        </ModalActions>
      </form>
    </Modal>
  );
}

export default function AdminTelegramTab() {
  const queryClient = useQueryClient();
  const { integrations, loading } = useIntegrationsContext();
  const telegramBots = integrations.filter((item) => item.type === 'telegram');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingBot, setEditingBot] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [testingId, setTestingId] = useState(null);
  const [testResults, setTestResults] = useState({});
  const [togglingId, setTogglingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [copiedCommands, setCopiedCommands] = useState(false);

  const handleCopyCommands = async () => {
    try {
      await navigator.clipboard.writeText(BOTFATHER_COMMANDS);
      setCopiedCommands(true);
      setTimeout(() => setCopiedCommands(false), 2000);
    } catch (err) {
      toastError('Failed to copy commands', err);
    }
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: integrationKeys.all });

  const handleSaved = () => {
    setModalOpen(false);
    setEditingBot(null);
    void invalidate();
  };

  const handleToggleEnabled = async (bot, nextEnabled) => {
    setTogglingId(bot.id);
    try {
      await integrationsService.patch(bot.id, { enabled: nextEnabled });
      await invalidate();
    } catch (err) {
      toastError('Failed to update Telegram bot', err);
    } finally {
      setTogglingId(null);
    }
  };

  const handleTest = async (bot) => {
    setTestingId(bot.id);
    setTestResults((prev) => ({ ...prev, [bot.id]: null }));
    try {
      const res = await integrationsService.test({ id: bot.id });
      const label = res?.username ? `@${res.username}` : res?.first_name || 'Connected';
      setTestResults((prev) => ({
        ...prev,
        [bot.id]: { ok: true, message: `Connected as ${label}` },
      }));
      await invalidate();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [bot.id]: { ok: false, message: err?.message || 'Connection test failed' },
      }));
      toastError('Telegram connection test failed', err);
    } finally {
      setTestingId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!confirmRemove) return;
    setDeletingId(confirmRemove.id);
    try {
      await integrationsService.remove(confirmRemove.id);
      if (editingBot?.id === confirmRemove.id) {
        setModalOpen(false);
        setEditingBot(null);
      }
      setConfirmRemove(null);
      await invalidate();
    } catch (err) {
      toastError('Failed to delete Telegram bot', err);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <SettingsTabHeader title="Telegram">
        Configure instance-wide Telegram bot(s). Once configured here, users link their Telegram
        handle in Settings → Integrations to start and continue Baguette sessions from Telegram.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="How to create & configure the bot"
          description="Set up your bot in @BotFather with Threaded Mode so users can simply message the bot in the main chat to automatically start new session threads."
        >
          <ol className="list-decimal list-inside space-y-2 text-sm text-secondary">
            <li>
              Open <strong className="text-fg">@BotFather</strong> in Telegram and run{' '}
              <code className="font-mono text-xs bg-inset px-1 py-0.5 rounded">/newbot</code> to
              create your bot and copy the HTTP API token.
            </li>
            <li>
              Enable <strong className="text-fg">Threaded Mode</strong> in{' '}
              <strong className="text-fg">@BotFather</strong> (Bot Settings →{' '}
              <strong className="text-fg">Threads Settings</strong> →{' '}
              <strong className="text-fg">Threaded Mode: ON</strong>). Whenever a user sends a
              message in the main chat, Baguette automatically creates a dedicated topic thread for
              that session and renames it as the session title updates.
            </li>
            <li>
              Under <strong className="text-fg">Threads Settings</strong>, enable{' '}
              <strong className="text-fg">Disallow users to create new threads</strong> (restricted
              mode) so topics are created and managed cleanly by Baguette rather than users creating
              empty topics manually.
            </li>
            <li>
              In the Telegram client, use <strong className="text-fg">Sidebar mode</strong> for
              topics for clean thread switching between active sessions.
            </li>
            <li>
              Run{' '}
              <code className="font-mono text-xs bg-inset px-1 py-0.5 rounded">/setcommands</code>{' '}
              with <strong className="text-fg">@BotFather</strong>, choose your bot, and paste the
              supported commands below:
              <div className="mt-2 relative rounded-md border border-border bg-inset p-3 pr-24">
                <pre
                  className="font-mono text-xs text-fg whitespace-pre overflow-x-auto"
                  data-testid="botfather-commands-block"
                >
                  {BOTFATHER_COMMANDS}
                </pre>
                <ConfigActionButton
                  size="sm"
                  icon={copiedCommands ? Check : Copy}
                  iconClassName={copiedCommands ? 'text-success' : ''}
                  onClick={handleCopyCommands}
                  className="absolute top-2 right-2"
                  aria-label="Copy BotFather commands"
                >
                  {copiedCommands ? 'Copied' : 'Copy'}
                </ConfigActionButton>
              </div>
            </li>
            <li>
              Add the bot name and token below, then click <strong className="text-fg">Test</strong>{' '}
              to verify connectivity and fetch its{' '}
              <code className="font-mono text-xs bg-inset px-1 py-0.5 rounded">@username</code>.
            </li>
          </ol>
        </SettingsSection>

        <SettingsSection
          title="Telegram bots"
          description="Baguette polls enabled bots via getUpdates and routes messages to each user matching their configured Telegram handle."
          headerAside={
            <ConfigAddButton
              onClick={() => {
                setEditingBot(null);
                setModalOpen(true);
              }}
            >
              Add Telegram bot
            </ConfigAddButton>
          }
        >
          {loading && telegramBots.length === 0 ? (
            <p className="text-sm text-faint">Loading Telegram bots…</p>
          ) : telegramBots.length === 0 ? (
            <ConfigListEmpty>
              No Telegram bot configured yet. Add one to enable Telegram sessions for your users.
            </ConfigListEmpty>
          ) : (
            <ConfigList>
              {telegramBots.map((bot) => {
                const testResult = testResults[bot.id];
                const botUsername = bot.config?.bot_username;
                const isBusy =
                  togglingId === bot.id || testingId === bot.id || deletingId === bot.id;

                return (
                  <ConfigListItem
                    key={bot.id}
                    data-testid="admin-telegram-bot-card"
                    dimmed={!bot.enabled}
                    leading={
                      <Toggle
                        checked={Boolean(bot.enabled)}
                        disabled={isBusy}
                        onChange={(next) => handleToggleEnabled(bot, next)}
                        title={bot.enabled ? 'Disable Telegram bot' : 'Enable Telegram bot'}
                        aria-label={`Enable ${bot.name}`}
                      />
                    }
                    actions={
                      <>
                        <TestConnectionButton
                          size="sm"
                          label="Test"
                          testing={testingId === bot.id}
                          disabled={isBusy}
                          onClick={() => handleTest(bot)}
                        />
                        <ConfigEditButton
                          title={`Edit ${bot.name}`}
                          onClick={() => {
                            setEditingBot(bot);
                            setModalOpen(true);
                          }}
                        />
                        <ConfigRemoveButton
                          title={`Delete ${bot.name}`}
                          disabled={deletingId !== null}
                          onClick={() => setConfirmRemove(bot)}
                        />
                      </>
                    }
                    footer={
                      testResult ? (
                        <div
                          className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs ${
                            testResult.ok
                              ? 'border-success/40 text-success'
                              : 'border-danger/40 text-danger'
                          }`}
                        >
                          {testResult.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden />
                          )}
                          <span>{testResult.message}</span>
                        </div>
                      ) : null
                    }
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TelegramIcon className="w-4 h-4 text-accent shrink-0" />
                      <span className="font-medium text-sm text-heading truncate">{bot.name}</span>
                      {botUsername ? (
                        <span className="text-xs text-faint font-mono truncate">
                          @{botUsername}
                        </span>
                      ) : null}
                      {!bot.enabled ? (
                        <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-secondary">
                          Off
                        </span>
                      ) : null}
                    </div>
                    {bot.token_masked ? (
                      <div className="text-xs text-faint font-mono truncate mt-0.5">
                        {bot.token_masked}
                      </div>
                    ) : null}
                  </ConfigListItem>
                );
              })}
            </ConfigList>
          )}
        </SettingsSection>
      </div>

      {modalOpen ? (
        <AdminTelegramBotModal
          initial={editingBot}
          onClose={() => {
            setModalOpen(false);
            setEditingBot(null);
          }}
          onSaved={handleSaved}
        />
      ) : null}

      {confirmRemove ? (
        <Modal maxWidth="max-w-md" padding="p-5">
          <ModalHeader
            title="Remove Telegram bot?"
            onClose={() => !deletingId && setConfirmRemove(null)}
            disabled={deletingId !== null}
          />
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Remove <strong className={TEXT_PRIMARY}>{confirmRemove.name}</strong>? Baguette will
            stop polling this bot and agents will no longer be able to send messages through it.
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
              onClick={() => void handleDeleteConfirm()}
              disabled={deletingId !== null}
              className={DANGER_BUTTON_CLASS}
            >
              {deletingId !== null ? 'Removing…' : 'Remove'}
            </button>
          </ModalActions>
        </Modal>
      ) : null}
    </div>
  );
}
