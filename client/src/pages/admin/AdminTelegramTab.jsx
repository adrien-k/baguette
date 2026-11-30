import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, Trash2, CheckCircle2, XCircle, Loader2, Copy, Check } from 'lucide-react';
import { integrationsService } from '../../feathers.js';
import { integrationKeys } from '../../queries/keys.js';
import { useIntegrationsContext } from '../../context/IntegrationsContext.jsx';
import { toastError } from '../../utils/toastError.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import TextInput from '../../components/TextInput.jsx';
import Toggle from '../../components/Toggle.jsx';
import TelegramIcon from '../../components/svg/TelegramIcon.jsx';
import {
  DANGER_BUTTON_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';
import { BANNER_DANGER, CARD_MUTED_CLASS } from '../../utils/ui.js';

const BOTFATHER_COMMANDS = [
  'archive - Archive session and close topic thread',
  'status - Check status of current session',
  'stop - Stop active builder turn',
  'id - Show session and topic IDs',
].join('\n');

function AdminTelegramBotForm({ initial, onCancel, onSaved }) {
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
    <form onSubmit={handleSubmit} className={`${CARD_MUTED_CLASS} p-4 space-y-4`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-fg">
          <TelegramIcon className="w-4 h-4 text-accent" />
          <span>{isEditing ? `Edit "${initial.name}"` : 'Add Telegram bot'}</span>
        </div>
        <Toggle checked={enabled} onChange={setEnabled} label="Enabled" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button type="submit" disabled={saving} className={PRIMARY_BUTTON_SIZED}>
          {saving ? 'Saving…' : isEditing ? 'Save changes' : 'Add bot'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className={GHOST_BUTTON_CLASS}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function AdminTelegramTab() {
  const queryClient = useQueryClient();
  const { integrations, loading } = useIntegrationsContext();
  const telegramBots = integrations.filter((item) => item.type === 'telegram');

  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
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
    setShowAddForm(false);
    setEditingId(null);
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

  const handleDelete = async (bot) => {
    setDeletingId(bot.id);
    try {
      await integrationsService.remove(bot.id);
      if (editingId === bot.id) setEditingId(null);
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
              <div className="mt-2 relative rounded-md border border-border bg-inset p-3 pr-20">
                <pre
                  className="font-mono text-xs text-fg whitespace-pre overflow-x-auto"
                  data-testid="botfather-commands-block"
                >
                  {BOTFATHER_COMMANDS}
                </pre>
                <button
                  type="button"
                  onClick={handleCopyCommands}
                  className={`${GHOST_BUTTON_CLASS} absolute top-2 right-2`}
                  aria-label="Copy BotFather commands"
                >
                  {copiedCommands ? (
                    <span className="inline-flex items-center gap-1 text-emerald-500">
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </span>
                  )}
                </button>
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
        >
          <div className="space-y-3">
            {loading && telegramBots.length === 0 ? (
              <p className="text-xs text-faint">Loading Telegram bots…</p>
            ) : null}

            {!loading && telegramBots.length === 0 && !showAddForm ? (
              <p className="text-sm text-faint">
                No Telegram bot configured yet. Add one to enable Telegram sessions for your users.
              </p>
            ) : null}

            {telegramBots.map((bot) => {
              if (editingId === bot.id) {
                return (
                  <AdminTelegramBotForm
                    key={bot.id}
                    initial={bot}
                    onCancel={() => setEditingId(null)}
                    onSaved={handleSaved}
                  />
                );
              }

              const testResult = testResults[bot.id];
              const botUsername = bot.config?.bot_username;

              return (
                <div
                  key={bot.id}
                  className={`${CARD_MUTED_CLASS} p-4 space-y-2.5`}
                  data-testid="admin-telegram-bot-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <TelegramIcon className="w-4 h-4 text-accent shrink-0" />
                      <span className="font-medium text-sm text-fg truncate">{bot.name}</span>
                      {botUsername ? (
                        <span className="text-xs text-faint font-mono">@{botUsername}</span>
                      ) : null}
                      {bot.token_masked ? (
                        <span className="text-xs text-faint font-mono">{bot.token_masked}</span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Toggle
                        checked={Boolean(bot.enabled)}
                        disabled={togglingId === bot.id}
                        onChange={(next) => handleToggleEnabled(bot, next)}
                        label={bot.enabled ? 'Enabled' : 'Disabled'}
                      />
                      <button
                        type="button"
                        onClick={() => handleTest(bot)}
                        disabled={testingId === bot.id}
                        className={GHOST_BUTTON_CLASS}
                      >
                        {testingId === bot.id ? (
                          <span className="inline-flex items-center gap-1">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Testing…
                          </span>
                        ) : (
                          'Test'
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddForm(false);
                          setEditingId(bot.id);
                        }}
                        className={GHOST_BUTTON_CLASS}
                        title={`Edit ${bot.name}`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(bot)}
                        disabled={deletingId === bot.id}
                        className={DANGER_BUTTON_CLASS}
                        title={`Delete ${bot.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {testResult ? (
                    <div
                      className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs ${
                        testResult.ok
                          ? 'bg-success/10 border border-success/30 text-success'
                          : BANNER_DANGER
                      }`}
                    >
                      {testResult.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{testResult.message}</span>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {showAddForm ? (
              <AdminTelegramBotForm onCancel={() => setShowAddForm(false)} onSaved={handleSaved} />
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setShowAddForm(true);
                  }}
                  className={`${PRIMARY_BUTTON_SIZED} inline-flex items-center gap-1.5`}
                >
                  <Plus className="w-4 h-4" />
                  Add Telegram bot
                </button>
              </div>
            )}
          </div>
        </SettingsSection>
      </div>
    </div>
  );
}
