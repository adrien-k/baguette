import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Shield, Settings } from 'lucide-react';
import { userTelegramSettingsService } from '../feathers.js';
import { userTelegramSettingsKeys } from '../queries/keys.js';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useAuth } from '../hooks/useAuth.jsx';
import { useUserTelegramSettings } from '../hooks/useUserTelegramSettings.js';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSaveRow, SettingsSection } from './SettingsSection.jsx';
import DefaultAgentPicker from './settings/DefaultAgentPicker.jsx';
import TextInput from './TextInput.jsx';
import TelegramIcon from './svg/TelegramIcon.jsx';
import { CARD_MUTED_CLASS } from '../utils/ui.js';

function buildModelPayload(model, paramsJson) {
  if (!model) return null;
  let modelParams = null;
  if (paramsJson) {
    try {
      modelParams = typeof paramsJson === 'string' ? JSON.parse(paramsJson) : paramsJson;
    } catch {
      modelParams = null;
    }
  }
  if (!Array.isArray(modelParams) || !modelParams.length) modelParams = null;
  return { model, model_params: modelParams };
}

export default function TelegramIntegrationsSection() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { integrations, loading: botsLoading } = useIntegrationsContext();
  const { repos = [] } = useRepoContext() ?? {};
  const { settings, loading: settingsLoading } = useUserTelegramSettings(Boolean(user?.approved));

  const telegramBots = integrations.filter((item) => item.type === 'telegram');

  const [telegramUsername, setTelegramUsername] = useState('');
  const [defaultChatId, setDefaultChatId] = useState('');
  const [repoRestrictionMode, setRepoRestrictionMode] = useState('all');
  const [selectedRepoIds, setSelectedRepoIds] = useState([]);
  const [inboundConfigId, setInboundConfigId] = useState(null);
  const [inboundModel, setInboundModel] = useState(null);
  const [inboundModelParamsJson, setInboundModelParamsJson] = useState(null);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const hydratedRef = useRef(false);

  const hydrateFromSettings = (row) => {
    if (!row) return;
    setTelegramUsername(row.telegram_username ? `@${row.telegram_username}` : '');
    setDefaultChatId(row.default_chat_id || '');
    const allowed = Array.isArray(row.allowed_repo_ids) ? row.allowed_repo_ids : null;
    setRepoRestrictionMode(allowed !== null ? 'selected' : 'all');
    setSelectedRepoIds(allowed ?? []);
    setInboundConfigId(row.inbound_agent_config_id ?? null);
    setInboundModel(row.inbound_model?.model ?? null);
    setInboundModelParamsJson(
      row.inbound_model?.model_params?.length
        ? JSON.stringify(row.inbound_model.model_params)
        : null
    );
  };

  useEffect(() => {
    if (!settings || hydratedRef.current) return;
    hydratedRef.current = true;
    hydrateFromSettings(settings);
  }, [settings]);

  const toggleRepoId = (repoId) => {
    setSelectedRepoIds((prev) =>
      prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [...prev, repoId]
    );
  };

  const handleSave = async (e) => {
    e?.preventDefault?.();
    if (repoRestrictionMode === 'selected' && selectedRepoIds.length === 0) {
      toastError(
        'Select at least one repository',
        new Error('Choose at least one repository or switch to "All linked repositories".')
      );
      return;
    }

    setSaving(true);
    setSaved(false);
    try {
      const updated = await userTelegramSettingsService.patch('me', {
        telegram_username: telegramUsername.trim() || null,
        default_chat_id: defaultChatId.trim() || null,
        allowed_repo_ids: repoRestrictionMode === 'selected' ? selectedRepoIds : null,
        inbound_agent_config_id: inboundConfigId,
        inbound_model: inboundConfigId
          ? buildModelPayload(inboundModel, inboundModelParamsJson)
          : null,
      });
      hydrateFromSettings(updated);
      await queryClient.invalidateQueries({ queryKey: userTelegramSettingsKeys.all });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      toastError('Failed to save Telegram settings', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      title="Telegram"
      description="Link your Telegram handle to start and continue Baguette Global sessions from Telegram, and optionally customize the model and repositories used for inbound chats."
    >
      <div className="space-y-5">
        {/* Available bots & usage instructions */}
        <div className={`${CARD_MUTED_CLASS} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-fg">
              <TelegramIcon className="w-4 h-4 text-accent shrink-0" />
              <span>Instance Telegram bot{telegramBots.length === 1 ? '' : 's'}</span>
            </div>
            {user?.admin ? (
              <Link
                to="/admin?tab=telegram"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                <Settings className="w-3.5 h-3.5" />
                Manage bots in Admin
              </Link>
            ) : null}
          </div>

          {botsLoading && telegramBots.length === 0 ? (
            <p className="text-xs text-faint">Loading Telegram bots…</p>
          ) : telegramBots.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {telegramBots.map((bot) => {
                const username = bot.config?.bot_username;
                return (
                  <div
                    key={bot.id}
                    className="inline-flex items-center gap-2 rounded-md border border-line bg-page px-2.5 py-1.5 text-xs"
                    data-testid="available-telegram-bot"
                  >
                    <TelegramIcon className="w-3.5 h-3.5 text-accent shrink-0" />
                    <span className="font-medium text-fg">{bot.name}</span>
                    {username ? (
                      <a
                        href={`https://t.me/${username}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 font-mono text-accent hover:underline"
                      >
                        @{username}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : null}
                    {!bot.enabled ? (
                      <span className="rounded border border-strong px-1.5 py-0.5 text-[10px] text-fg-muted">
                        Disabled
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-faint">
              No Telegram bot is configured on this instance yet.{' '}
              {user?.admin ? (
                <>
                  Add a bot in{' '}
                  <Link to="/admin?tab=telegram" className="text-accent hover:underline">
                    Admin → Telegram
                  </Link>
                  .
                </>
              ) : (
                'Ask an administrator to configure a Telegram bot in Admin → Telegram.'
              )}
            </p>
          )}

          <div className="border-t border-line/60 pt-3 space-y-2 text-xs text-faint leading-relaxed">
            <p className="font-medium text-secondary">How to use</p>
            <ol className="list-decimal list-inside space-y-1">
              <li>
                Enter your Telegram handle (e.g.{' '}
                <code className="font-mono text-secondary">@yourhandle</code>) below and save so
                Baguette accepts chats from you.
              </li>
              <li>
                Open the bot in Telegram and send any message in the main chat to automatically
                start a new Baguette session thread.
              </li>
              <li>
                Reply inside that thread to continue the same session, or send another message in
                the main chat to start a new thread. Optional helpers:{' '}
                <code className="font-mono text-secondary">/status</code>,{' '}
                <code className="font-mono text-secondary">/stop</code>,{' '}
                <code className="font-mono text-secondary">/id</code>.
              </li>
            </ol>

            <details className="pt-1">
              <summary className="cursor-pointer font-medium text-secondary hover:text-fg">
                How Telegram bots are created &amp; configured (Admin)
              </summary>
              <p className="mt-1.5 text-faint">
                Admins create one instance-wide bot via{' '}
                <strong className="text-secondary">@BotFather</strong> (
                <code className="font-mono text-secondary">/newbot</code>), enable{' '}
                <strong className="text-secondary">Threaded Mode</strong> and restricted threads (
                <strong className="text-secondary">Disallow users to create new threads</strong>)
                under Bot Settings → Threads Settings, and save the bot token in{' '}
                <strong className="text-secondary">Admin → Telegram</strong>.
              </p>
            </details>
          </div>
        </div>

        {/* Per-user preferences form */}
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="telegram-user-handle"
                className="block text-sm font-medium text-secondary mb-1"
              >
                Your Telegram handle
              </label>
              <TextInput
                id="telegram-user-handle"
                type="text"
                value={telegramUsername}
                onChange={(e) => setTelegramUsername(e.target.value)}
                placeholder="@adrien"
                className="font-mono"
                disabled={settingsLoading}
              />
              <p className="mt-1 text-xs text-faint">
                Baguette accepts all chats (DMs, threads, and groups) sent by this Telegram handle
                and routes them to your account.
              </p>
            </div>

            <div>
              <label
                htmlFor="telegram-default-chat-id"
                className="block text-sm font-medium text-secondary mb-1"
              >
                Default chat ID <span className="text-faint font-normal">(optional)</span>
              </label>
              <TextInput
                id="telegram-default-chat-id"
                type="text"
                value={defaultChatId}
                onChange={(e) => setDefaultChatId(e.target.value)}
                placeholder="123456789"
                className="font-mono"
                disabled={settingsLoading}
              />
              <p className="mt-1 text-xs text-faint">
                Used when repo sessions send notifications via TelegramSendMessage. Auto-filled on
                your first DM with the bot, or copy from <code className="font-mono">/id</code>.
              </p>
            </div>
          </div>

          <div className="border-t border-line/60 pt-4">
            <DefaultAgentPicker
              title="Inbound session model"
              description="Optional SDK, model, and parameters for sessions started from Telegram threads or messages."
              inheritLabel="Default builder"
              inheritModeDescription="Use your default builder configuration and model from Settings → Agent."
              fixedModeLabel="Set explicit model"
              fixedModeDescription="Use a specific agent configuration, model, and parameters for Telegram-originated sessions."
              modelModeRadioName="telegram-inbound-model-mode"
              configId={inboundConfigId}
              onConfigIdChange={setInboundConfigId}
              model={inboundModel}
              modelParamsJson={inboundModelParamsJson}
              onModelChange={setInboundModel}
              onModelParamsJsonChange={setInboundModelParamsJson}
            />
          </div>

          <div className="border-t border-line/60 pt-4 space-y-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-secondary">
              <Shield className="w-3.5 h-3.5 text-faint" />
              <span>Allowed repositories</span>
            </div>
            <p className="text-xs text-faint">
              Restrict which repositories your Telegram-originated sessions can inspect or spawn
              child sessions on.
            </p>
            <div className="flex flex-wrap gap-4 pt-0.5">
              <label className="inline-flex items-center gap-2 text-sm text-secondary cursor-pointer">
                <input
                  type="radio"
                  name="telegram-repo-restriction-mode"
                  value="all"
                  checked={repoRestrictionMode === 'all'}
                  onChange={() => setRepoRestrictionMode('all')}
                  className="accent-brand"
                />
                All linked repositories
              </label>
              <label className="inline-flex items-center gap-2 text-sm text-secondary cursor-pointer">
                <input
                  type="radio"
                  name="telegram-repo-restriction-mode"
                  value="selected"
                  checked={repoRestrictionMode === 'selected'}
                  onChange={() => setRepoRestrictionMode('selected')}
                  className="accent-brand"
                />
                Selected repositories
              </label>
            </div>

            {repoRestrictionMode === 'selected' ? (
              <div className="mt-2 rounded-md border border-line bg-page p-2.5 space-y-1.5 max-h-48 overflow-y-auto">
                {repos.length === 0 ? (
                  <p className="text-xs text-faint">
                    No linked repositories yet. Add repositories under Settings → Repositories.
                  </p>
                ) : (
                  repos.map((repo) => {
                    const checked = selectedRepoIds.includes(repo.id);
                    return (
                      <label
                        key={repo.id}
                        className="flex items-center gap-2 rounded px-2 py-1 text-xs text-secondary hover:bg-control cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRepoId(repo.id)}
                          className="accent-brand"
                        />
                        <span className="font-mono truncate">{repo.full_name}</span>
                      </label>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>

          <div className="pt-2 border-t border-line/60">
            <SettingsSaveRow
              saving={saving}
              saved={saved}
              disabled={settingsLoading}
              onSave={handleSave}
            />
          </div>
        </form>
      </div>
    </SettingsSection>
  );
}
