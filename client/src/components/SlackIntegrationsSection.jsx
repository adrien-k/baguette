import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, MessageSquare, Settings } from 'lucide-react';
import { userIntegrationSettingsService } from '../feathers.js';
import { userIntegrationSettingsKeys } from '../queries/keys.js';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useAuth } from '../hooks/useAuth.jsx';
import {
  useUserIntegrationSettings,
  useUserSlackLinks,
} from '../hooks/useUserIntegrationSettings.js';
import { toastError } from '../utils/toastError.jsx';
import { SettingsSaveRow, SettingsSection, SettingsTabHeader } from './SettingsSection.jsx';
import ConnectedReposPicker from './settings/ConnectedReposPicker.jsx';
import SlackIcon from './svg/SlackIcon.jsx';
import { CARD_MUTED_CLASS } from '../utils/ui.js';

function SlackAppCard({ app, userSetting, slackLink, repos, settingsLoading }) {
  const queryClient = useQueryClient();
  const [repoMode, setRepoMode] = useState('all');
  const [selectedRepoIds, setSelectedRepoIds] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const hydratedKeyRef = useRef(null);

  useEffect(() => {
    const key = `${app.id}:${userSetting?.updated_at ?? 'none'}`;
    if (hydratedKeyRef.current === key) return;
    hydratedKeyRef.current = key;
    const allowed = Array.isArray(userSetting?.allowed_repo_ids)
      ? userSetting.allowed_repo_ids
      : null;
    setRepoMode(allowed !== null ? 'selected' : 'all');
    setSelectedRepoIds(allowed ?? []);
  }, [app.id, userSetting]);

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
      await userIntegrationSettingsService.patch(app.id, {
        allowed_repo_ids: repoMode === 'selected' ? selectedRepoIds : null,
      });
      await queryClient.invalidateQueries({ queryKey: userIntegrationSettingsKeys.all });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      toastError(`Failed to save settings for ${app.name}`, err);
    } finally {
      setSaving(false);
    }
  };

  const teamName = app.config?.team_name;
  const adminRestrictedIds = Array.isArray(app.config?.allowed_repo_ids)
    ? app.config.allowed_repo_ids
    : null;

  return (
    <SettingsSection
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <SlackIcon className="w-4 h-4 text-accent shrink-0" />
          <span>{app.name}</span>
          {teamName ? <span className="text-xs font-normal text-faint">({teamName})</span> : null}
          {!app.enabled ? (
            <span className="rounded border border-strong px-1.5 py-0.5 text-[10px] font-normal text-fg-muted">
              Disabled
            </span>
          ) : null}
        </span>
      }
    >
      <form onSubmit={handleSave} className="space-y-4">
        {slackLink ? (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Account linked (<code className="font-mono">{slackLink.slack_user_id}</code>). Tag the
              bot in Slack to start or continue sessions.
            </span>
          </div>
        ) : (
          <div
            className="flex items-start gap-2.5 rounded-md border border-line bg-inset px-3 py-2.5 text-xs text-secondary"
            data-testid={`slack-auth-hint-${app.id}`}
          >
            <MessageSquare className="w-4 h-4 shrink-0 text-accent mt-0.5" />
            <span>
              Your Slack account is not linked to this app yet. Chat with the agent in Slack (tag{' '}
              <strong className="text-fg">@{app.name}</strong> or mention{' '}
              <code className="font-mono text-fg">baguette</code>) to receive a private link and
              initiate authentication.
            </span>
          </div>
        )}

        <ConnectedReposPicker
          radioName={`slack-repo-mode-${app.id}`}
          mode={repoMode}
          onModeChange={setRepoMode}
          selectedRepoIds={selectedRepoIds}
          onToggleRepoId={toggleRepoId}
          repos={repos}
          title="Connected repositories"
          description={
            adminRestrictedIds?.length
              ? 'Restrict which repositories your Slack sessions on this app can access (within the repositories enabled by your admin).'
              : 'Restrict which repositories your Slack-originated sessions on this app can inspect or spawn child sessions on.'
          }
        />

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

function slackAppsBody({
  appsLoading,
  slackApps,
  user,
  settingsByIntegrationId,
  linkByIntegrationId,
  repos,
  settingsLoading,
  linksLoading,
}) {
  if (appsLoading && slackApps.length === 0) {
    return <p className="text-sm text-faint">Loading Slack apps…</p>;
  }
  if (slackApps.length === 0) {
    return (
      <div className={`${CARD_MUTED_CLASS} p-4 text-xs text-faint`}>
        No Slack app is configured on this instance yet.{' '}
        {user?.admin ? (
          <>
            Add an app in{' '}
            <Link to="/admin?tab=slack" className="text-accent hover:underline">
              Admin → Slack
            </Link>
            .
          </>
        ) : (
          'Ask an administrator to configure a Slack app in Admin → Slack.'
        )}
      </div>
    );
  }
  return slackApps.map((app) => (
    <SlackAppCard
      key={app.id}
      app={app}
      userSetting={settingsByIntegrationId.get(String(app.id)) ?? null}
      slackLink={linkByIntegrationId.get(String(app.id)) ?? null}
      repos={repos}
      settingsLoading={settingsLoading || linksLoading}
    />
  ));
}

export default function SlackIntegrationsSection() {
  const { user } = useAuth();
  const { integrations, loading: appsLoading } = useIntegrationsContext();
  const { repos = [] } = useRepoContext() ?? {};
  const enabled = Boolean(user?.approved);
  const { settingsByIntegrationId, loading: settingsLoading } = useUserIntegrationSettings(enabled);
  const { linkByIntegrationId, loading: linksLoading } = useUserSlackLinks(enabled);

  const slackApps = integrations.filter((item) => item.type === 'slack');

  return (
    <div>
      <SettingsTabHeader title="Slack">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Configure your connected repositories for each Slack app and check your account link
            status.
          </span>
          {user?.admin ? (
            <Link
              to="/admin?tab=slack"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <Settings className="w-3.5 h-3.5" />
              Manage apps in Admin
            </Link>
          ) : null}
        </span>
      </SettingsTabHeader>

      <div className="space-y-6">
        {slackAppsBody({
          appsLoading,
          slackApps,
          user,
          settingsByIntegrationId,
          linkByIntegrationId,
          repos,
          settingsLoading,
          linksLoading,
        })}
      </div>
    </div>
  );
}
