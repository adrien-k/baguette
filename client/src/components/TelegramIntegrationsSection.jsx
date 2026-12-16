import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Settings } from 'lucide-react';
import { userIntegrationSettingsService, userTelegramSettingsService } from '../feathers.js';
import { userIntegrationSettingsKeys, userTelegramSettingsKeys } from '../queries/keys.js';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useAuth } from '../hooks/useAuth.jsx';
import { useUserTelegramSettings } from '../hooks/useUserTelegramSettings.js';
import { useUserIntegrationSettings } from '../hooks/useUserIntegrationSettings.js';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSaveRow, SettingsSection, SettingsTabHeader } from './SettingsSection.jsx';
import ConnectedReposPicker from './settings/ConnectedReposPicker.jsx';
import TextInput from './TextInput.jsx';
import TelegramIcon from './svg/TelegramIcon.jsx';
import { CARD_MUTED_CLASS } from '../utils/ui.js';

function TelegramBotCard({ bot, userSetting, repos, settingsLoading }) {
  const queryClient = useQueryClient();
  const [defaultChatId, setDefaultChatId] = useState('');
  const [repoMode, setRepoMode] = useState('all');
  const [selectedRepoIds, setSelectedRepoIds] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const hydratedKeyRef = useRef(null);

  useEffect(() => {
    const key = `${bot.id}:${userSetting?.updated_at ?? 'none'}`;
    if (hydratedKeyRef.current === key) return;
    hydratedKeyRef.current = key;
    setDefaultChatId(userSetting?.default_chat_id || '');
    const allowed = Array.isArray(userSetting?.allowed_repo_ids)
      ? userSetting.allowed_repo_ids
      : null;
    setRepoMode(allowed !== null ? 'selected' : 'all');
    setSelectedRepoIds(allowed ?? []);
  }, [bot.id, userSetting]);

  const toggleRepoId = (repoId) => {
    setSelectedRepoIds((prev) =>
      prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [...prev, repoId]
    );
  };

  const handleSave = async (e) => {
    e?.preventDefault?.();
    if (repoMode === 'selected' && selectedRepoIds.length === 0) {
      toastError(
        'Select at least one repository',
        new Error('Choose at least one repository or switch to "All linked repositories".')
      );
      return;
    }

    setSaving(true);
    setSaved(false);
    try {
      await userIntegrationSettingsService.patch(bot.id, {
        default_chat_id: defaultChatId.trim() || null,
        allowed_repo_ids: repoMode === 'selected' ? selectedRepoIds : null,
      });
      await queryClient.invalidateQueries({ queryKey: userIntegrationSettingsKeys.all });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      toastError(`Failed to save settings for ${bot.name}`, err);
    } finally {
      setSaving(false);
    }
  };

  const username = bot.config?.bot_username;

  return (
    <SettingsSection
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <TelegramIcon className="w-4 h-4 text-accent shrink-0" />
          <span>{bot.name}</span>
          {username ? (
            <a
              href={`https://t.me/${username}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-xs font-mono font-normal text-accent hover:underline"
            >
              @{username}
              <ExternalLink className="w-3 h-3" />
            </a>
          ) : null}
          {!bot.enabled ? (
            <span className="rounded border border-strong px-1.5 py-0.5 text-[10px] font-normal text-fg-muted">
              Disabled
            </span>
          ) : null}
        </span>
      }
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div>
          <label
            htmlFor={`telegram-default-chat-id-${bot.id}`}
            className="block text-sm font-medium text-secondary mb-1"
          >
            Chat ID <span className="text-faint font-normal">(optional)</span>
          </label>
          <TextInput
            id={`telegram-default-chat-id-${bot.id}`}
            type="text"
            value={defaultChatId}
            onChange={(e) => setDefaultChatId(e.target.value)}
            placeholder="123456789"
            className="font-mono max-w-sm"
            disabled={settingsLoading}
          />
          <p className="mt-1 text-xs text-faint">
            Used when repo sessions send notifications via TelegramSendMessage. Auto-filled on your
            first DM with this bot, or copy from <code className="font-mono">/id</code>.
          </p>
        </div>

        <div className="border-t border-line/60 pt-4">
          <ConnectedReposPicker
            radioName={`telegram-repo-restriction-mode-${bot.id}`}
            mode={repoMode}
            onModeChange={setRepoMode}
            selectedRepoIds={selectedRepoIds}
            onToggleRepoId={toggleRepoId}
            repos={repos}
            title="Connected repositories"
            description="Restrict which repositories your Telegram-originated sessions on this bot can inspect or spawn child sessions on."
          />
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
    </SettingsSection>
  );
}

function telegramBotsBody({
  botsLoading,
  telegramBots,
  user,
  settingsByIntegrationId,
  repos,
  perAppLoading,
}) {
  if (botsLoading && telegramBots.length === 0) {
    return <p className="text-sm text-faint">Loading Telegram bots…</p>;
  }
  if (telegramBots.length === 0) {
    return (
      <div className={`${CARD_MUTED_CLASS} p-4 text-xs text-faint`}>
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
      </div>
    );
  }
  return telegramBots.map((bot) => (
    <TelegramBotCard
      key={bot.id}
      bot={bot}
      userSetting={settingsByIntegrationId.get(String(bot.id)) ?? null}
      repos={repos}
      settingsLoading={perAppLoading}
    />
  ));
}

export default function TelegramIntegrationsSection() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { integrations, loading: botsLoading } = useIntegrationsContext();
  const { repos = [] } = useRepoContext() ?? {};
  const enabled = Boolean(user?.approved);
  const { settings, loading: settingsLoading } = useUserTelegramSettings(enabled);
  const { settingsByIntegrationId, loading: perAppLoading } = useUserIntegrationSettings(enabled);

  const telegramBots = integrations.filter((item) => item.type === 'telegram');

  const [telegramUsername, setTelegramUsername] = useState('');

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const hydratedRef = useRef(false);

  const hydrateFromSettings = (row) => {
    if (!row) return;
    setTelegramUsername(row.telegram_username ? `@${row.telegram_username}` : '');
  };

  useEffect(() => {
    if (!settings || hydratedRef.current) return;
    hydratedRef.current = true;
    hydrateFromSettings(settings);
  }, [settings]);

  const handleAccountSave = async (e) => {
    e?.preventDefault?.();
    setSaving(true);
    setSaved(false);
    try {
      const updated = await userTelegramSettingsService.patch('me', {
        telegram_username: telegramUsername.trim() || null,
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
    <div>
      <SettingsTabHeader title="Telegram">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Link your Telegram handle and configure chat IDs and connected repositories per Telegram
            bot.
          </span>
          {user?.admin ? (
            <Link
              to="/admin?tab=telegram"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <Settings className="w-3.5 h-3.5" />
              Manage bots in Admin
            </Link>
          ) : null}
        </span>
      </SettingsTabHeader>

      <div className="space-y-6">
        {/* Telegram username card */}
        <SettingsSection
          title="Telegram username"
          description="Baguette accepts chats (DMs, threads, and groups) sent by this Telegram handle and routes them to your account."
        >
          <form onSubmit={handleAccountSave} className="space-y-4">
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
                className="font-mono max-w-sm"
                disabled={settingsLoading}
              />
              <p className="mt-1 text-xs text-faint">
                Open any configured bot in Telegram and send a message to start a session thread.
                Helpers: <code className="font-mono text-secondary">/status</code>,{' '}
                <code className="font-mono text-secondary">/stop</code>,{' '}
                <code className="font-mono text-secondary">/id</code>.
              </p>
            </div>

            <div className="pt-2 border-t border-line/60">
              <SettingsSaveRow
                saving={saving}
                saved={saved}
                disabled={settingsLoading}
                onSave={handleAccountSave}
              />
            </div>
          </form>
        </SettingsSection>

        {/* Per-bot cards */}
        {telegramBotsBody({
          botsLoading,
          telegramBots,
          user,
          settingsByIntegrationId,
          repos,
          perAppLoading,
        })}
      </div>
    </div>
  );
}
