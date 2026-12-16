import { useEffect, useId, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  BookOpen,
  GitBranch,
  Bell,
  KeyRound,
  Puzzle,
  Blocks,
  ScrollText,
  User,
} from 'lucide-react';
import { toastError } from '../utils/toastError.jsx';
import { usersService, reposService, userReposService } from '../feathers.js';
import { repoKeys } from '../queries/keys.js';
import { useAuth } from '../hooks/useAuth.jsx';
import { useCurrentUser } from '../context/CurrentUserContext.jsx';
import { requestNotificationPermission } from '../utils/notifications.js';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useSessionsContext } from '../context/SessionsContext.jsx';
import { repoDisplayName, repoAccessModeLabel } from '../utils/repoDisplayName.js';
import Alert from '../components/Alert.jsx';
import { LoadingState } from '../components/Spinner.jsx';
import McpAccessSection from '../components/McpAccessSection.jsx';
import McpServersSection from '../components/McpServersSection.jsx';
import SlackIntegrationsSection from '../components/SlackIntegrationsSection.jsx';
import TelegramIntegrationsSection from '../components/TelegramIntegrationsSection.jsx';
import SlackIcon from '../components/svg/SlackIcon.jsx';
import TelegramIcon from '../components/svg/TelegramIcon.jsx';
import RepoSearchInput from '../components/RepoSearchInput.jsx';
import PublicRepoSearchInput from '../components/PublicRepoSearchInput.jsx';
import GroupedRepositoriesList from '../components/GroupedRepositoriesList.jsx';
import RepoFixedPushBranchesControl from '../components/RepoFixedPushBranchesControl.jsx';
import { SecretsTab, SkillsTab, PluginsTab } from './settings/GlobalSettingsSections.jsx';
import AgentSettingsTab from './settings/AgentSettingsTab.jsx';
import AccountSettingsTab from './settings/AccountSettingsTab.jsx';
import PromptsSettingsTab from './settings/PromptsSettingsTab.jsx';
import {
  SettingsSection,
  SettingsTabHeader,
  SettingsSaveRow,
} from '../components/SettingsSection.jsx';
import DefaultRepositoryPicker from '../components/settings/DefaultRepositoryPicker.jsx';
import MaskedSecretInput from '../components/MaskedSecretInput.jsx';
import TextInput from '../components/TextInput.jsx';
import ConfirmModal from '../components/ConfirmModal.jsx';
import { ConfigListItem } from '../components/ConfigList.jsx';
import { ConfigAddButton, ConfigRemoveButton } from '../components/ConfigActionButtons.jsx';
import { PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';
import { BANNER_WARN, TEXT_MUTED, TEXT_PRIMARY, TEXT_SUCCESS } from '../utils/ui.js';

function RepositoriesTab({ settings, onSave }) {
  const { user } = useAuth();
  const { repos, loading: reposLoading, refetch: refetchRepos } = useRepoContext();
  const { refetch: refetchSessions } = useSessionsContext();
  const [branchPrefix, setBranchPrefix] = useState('baguette/');
  const [branchSaving, setBranchSaving] = useState(false);
  const [branchSaved, setBranchSaved] = useState(false);
  const [defaultRepoId, setDefaultRepoId] = useState(null);
  const [defaultRepoSaving, setDefaultRepoSaving] = useState(false);
  const [defaultRepoSaved, setDefaultRepoSaved] = useState(false);
  const branchPrefixId = useId();
  const githubTokenId = useId();

  useEffect(() => {
    if (!settings) return;
    setBranchPrefix(settings.branch_prefix ?? 'baguette/');
    setDefaultRepoId(settings.default_repo_id ?? null);
  }, [settings]);

  const handleDefaultRepoSave = async () => {
    if (!user?.id) return;
    setDefaultRepoSaving(true);
    setDefaultRepoSaved(false);
    try {
      const updated = await usersService.patch(user.id, { default_repo_id: defaultRepoId });
      onSave(updated);
      setDefaultRepoSaved(true);
      setTimeout(() => setDefaultRepoSaved(false), 2000);
    } catch (err) {
      toastError('Failed to save default repository', err);
    } finally {
      setDefaultRepoSaving(false);
    }
  };

  const handleBranchSave = async (e) => {
    e.preventDefault();
    if (!user?.id) return;
    setBranchSaving(true);
    setBranchSaved(false);
    try {
      const updated = await usersService.patch(user.id, { branch_prefix: branchPrefix });
      onSave(updated);
      setBranchSaved(true);
      setTimeout(() => setBranchSaved(false), 2000);
    } catch (err) {
      toastError('Failed to save branch settings', err);
    } finally {
      setBranchSaving(false);
    }
  };

  // GitHub repo state
  const [selectedRepo, setSelectedRepo] = useState('');
  const [selectedPublicRepo, setSelectedPublicRepo] = useState('');
  const [adding, setAdding] = useState(false);
  const [addingPublic, setAddingPublic] = useState(false);
  const [addResult, setAddResult] = useState(null);
  const [unlinkingId, setUnlinkingId] = useState(null);
  const [confirmUnlink, setConfirmUnlink] = useState(null);
  const [togglingShowInAllId, setTogglingShowInAllId] = useState(null);
  const [savingFixedPushId, setSavingFixedPushId] = useState(null);
  const queryClient = useQueryClient();
  const [githubToken, setGithubToken] = useState(null);
  const [githubTokenDirty, setGithubTokenDirty] = useState(false);
  const [githubTokenSaving, setGithubTokenSaving] = useState(false);
  const [githubTokenSaved, setGithubTokenSaved] = useState(false);

  // New local repo state
  const [localName, setLocalName] = useState('');
  const [addingLocal, setAddingLocal] = useState(false);
  const addGithubRepo = async (fullName, { onSuccess }) => {
    setAddResult(null);
    try {
      const result = await reposService.create({ full_name: fullName });
      onSuccess();
      setAddResult(result);
      await refetchRepos();
    } catch (err) {
      toastError('Failed to add repository', err);
    }
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!selectedRepo) return;
    setAdding(true);
    try {
      await addGithubRepo(selectedRepo, { onSuccess: () => setSelectedRepo('') });
    } finally {
      setAdding(false);
    }
  };

  const handleAddPublic = async (e) => {
    e.preventDefault();
    if (!selectedPublicRepo) return;
    setAddingPublic(true);
    try {
      await addGithubRepo(selectedPublicRepo, { onSuccess: () => setSelectedPublicRepo('') });
    } finally {
      setAddingPublic(false);
    }
  };

  const handleAddLocal = async (e) => {
    e.preventDefault();
    if (!localName.trim()) return;
    setAddingLocal(true);
    try {
      const result = await reposService.createLocal({ name: localName.trim() });
      setLocalName('');
      setAddResult(result);
      await refetchRepos();
    } catch (err) {
      toastError('Failed to create repository', err);
    } finally {
      setAddingLocal(false);
    }
  };

  const handleFixedPushBranchesSave = async (repo, branches) => {
    if (!repo?.id) return false;
    setSavingFixedPushId(repo.id);
    try {
      await reposService.patch(repo.id, { agent_fixed_push_branches: branches });
      await queryClient.invalidateQueries({ queryKey: repoKeys.all });
      await refetchRepos();
      return true;
    } catch (err) {
      toastError('Failed to save agent push branches', err);
      return false;
    } finally {
      setSavingFixedPushId(null);
    }
  };

  const handleShowInAllSessionsChange = async (repo, checked) => {
    if (!repo.user_repo_id) return;
    setTogglingShowInAllId(repo.id);
    try {
      await userReposService.patch(repo.user_repo_id, { show_in_all_sessions: checked });
      await refetchRepos();
      refetchSessions();
    } catch (err) {
      toastError('Failed to update repository setting', err);
    } finally {
      setTogglingShowInAllId(null);
    }
  };

  const handleGithubTokenSave = async () => {
    if (!user?.id || !githubTokenDirty) return;
    setGithubTokenSaving(true);
    setGithubTokenSaved(false);
    try {
      const updated = await usersService.patch(user.id, {
        github_token: githubToken ?? '',
      });
      onSave(updated);
      setGithubToken(null);
      setGithubTokenDirty(false);
      setGithubTokenSaved(true);
      setTimeout(() => setGithubTokenSaved(false), 2000);
    } catch (err) {
      toastError('Failed to save GitHub token', err);
    } finally {
      setGithubTokenSaving(false);
    }
  };

  const handleUnlinkClick = (repo) => setConfirmUnlink(repo);
  const handleUnlinkCancel = () => setConfirmUnlink(null);

  const handleUnlinkConfirm = async () => {
    if (!confirmUnlink) return;
    setUnlinkingId(confirmUnlink.id);
    try {
      await reposService.unlink(confirmUnlink.id);
      setConfirmUnlink(null);
      await refetchRepos();
    } catch (err) {
      toastError('Failed to remove repository', err);
    } finally {
      setUnlinkingId(null);
    }
  };

  const addedNames = new Set(repos.map((r) => r.full_name));

  return (
    <div>
      <SettingsTabHeader title="Repositories">
        Repositories you can start sessions on. Link GitHub remotes, or create local ones. Per-repo
        prompts are under Prompts.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Default repository"
          description="Pre-selects the repository on the All sessions builder until you pick a different one for that visit."
        >
          <DefaultRepositoryPicker
            defaultRepoId={defaultRepoId}
            onDefaultRepoIdChange={setDefaultRepoId}
            repos={repos}
            reposLoading={reposLoading}
          />
          <SettingsSaveRow
            saving={defaultRepoSaving}
            saved={defaultRepoSaved}
            onSave={handleDefaultRepoSave}
            disabled={defaultRepoSaving}
          />
        </SettingsSection>

        <SettingsSection
          title="Branch"
          description="Default prefix for new session branches created from the dashboard or MCP."
        >
          <form onSubmit={handleBranchSave} className="space-y-3">
            <div>
              <label
                htmlFor={branchPrefixId}
                className="block text-sm font-medium text-secondary mb-1"
              >
                Branch prefix
              </label>
              <TextInput
                id={branchPrefixId}
                type="text"
                value={branchPrefix}
                onChange={(e) => setBranchPrefix(e.target.value)}
                placeholder="baguette/"
                className="font-mono"
              />
              <p className="mt-1 text-xs text-faint">
                Prefix added to all generated branch names. Leave empty for no prefix.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button type="submit" disabled={branchSaving} className={PRIMARY_BUTTON_SIZED}>
                {branchSaving ? 'Saving…' : 'Save'}
              </button>
              {branchSaved ? <span className={`text-sm ${TEXT_SUCCESS}`}>Saved</span> : null}
            </div>
          </form>
        </SettingsSection>

        <SettingsSection
          title="GitHub token"
          description="Optional personal access token for GitHub API calls (listing repos, branches, PRs). When set, it is used instead of the token from GitHub App sign-in."
        >
          <div>
            <label
              htmlFor={githubTokenId}
              className="block text-sm font-medium text-secondary mb-1"
            >
              Personal access token
            </label>
            <MaskedSecretInput
              id={githubTokenId}
              maskedValue={settings?.github_token}
              placeholder="ghp_… or github_pat_…"
              onChange={(val, dirty) => {
                setGithubToken(val);
                setGithubTokenDirty(dirty);
              }}
            />
            <p className="mt-1 text-xs text-faint">
              Fine-grained or classic PAT with access to the repositories you use in Baguette. To
              clear a stored token, focus the field and save with it emptied (type a character,
              delete it), then save.
            </p>
          </div>
          <SettingsSaveRow
            saving={githubTokenSaving}
            saved={githubTokenSaved}
            onSave={handleGithubTokenSave}
            disabled={!githubTokenDirty}
          />
        </SettingsSection>

        <SettingsSection
          title="My repositories"
          description="Repositories linked to your account. Removing one cleans up its data if no other users have it linked."
        >
          <div className="space-y-6">
            <div>
              <h4 className="text-xs font-medium text-fg-muted mb-2">Add from GitHub</h4>
              <form onSubmit={handleAdd}>
                <RepoSearchInput
                  value={selectedRepo}
                  onSelect={setSelectedRepo}
                  addedNames={addedNames}
                  trailing={
                    <ConfigAddButton
                      type="submit"
                      size="md"
                      disabled={adding || !selectedRepo}
                      className="py-2.5"
                    >
                      {adding ? 'Adding…' : 'Add'}
                    </ConfigAddButton>
                  }
                />
              </form>
            </div>

            <div>
              <h4 className="text-xs font-medium text-fg-muted mb-2">Add a public repository</h4>
              <form onSubmit={handleAddPublic}>
                <PublicRepoSearchInput
                  value={selectedPublicRepo}
                  onSelect={setSelectedPublicRepo}
                  addedNames={addedNames}
                  trailing={
                    <ConfigAddButton
                      type="submit"
                      size="md"
                      disabled={addingPublic || !selectedPublicRepo}
                      className="py-2.5"
                    >
                      {addingPublic ? 'Adding…' : 'Add'}
                    </ConfigAddButton>
                  }
                />
              </form>
            </div>

            <div>
              <h4 className="text-xs font-medium text-fg-muted mb-2">
                Create a local repository (no GitHub required)
              </h4>
              <form onSubmit={handleAddLocal} className="flex flex-col sm:flex-row gap-2">
                <TextInput
                  type="text"
                  value={localName}
                  onChange={(e) => setLocalName(e.target.value)}
                  placeholder="Repository name (e.g. my-project)"
                  required
                  className="flex-1"
                />
                <ConfigAddButton
                  type="submit"
                  size="md"
                  disabled={addingLocal || !localName.trim()}
                  className="py-2.5"
                >
                  {addingLocal ? 'Creating…' : 'Create'}
                </ConfigAddButton>
              </form>
            </div>

            {addResult && !addResult.hasBaguetteConfig && (
              <div className={`${BANNER_WARN} rounded-xl px-4 py-3`}>
                <p className="text-sm text-warning">
                  <strong>{addResult.repo.full_name}</strong> doesn&apos;t have a baguette
                  configuration yet. Start a session on this repo — the agent will offer to
                  configure it automatically.
                </p>
                <button
                  onClick={() => setAddResult(null)}
                  className="mt-2 text-sm text-fg-muted hover:text-secondary"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-line pt-6 mt-2">
            <GroupedRepositoriesList
              repos={repos}
              emptyMessage="No repositories added"
              renderRepo={(r) => (
                <ConfigListItem
                  key={r.id}
                  actions={
                    <ConfigRemoveButton
                      onClick={() => handleUnlinkClick(r)}
                      disabled={unlinkingId !== null}
                    />
                  }
                >
                  <div className="flex items-center gap-2">
                    <code className="text-sm text-fg font-medium">
                      {repoDisplayName(r.full_name)}
                    </code>
                    <span className="text-xs bg-control-hover text-secondary px-1.5 py-0.5 rounded font-mono">
                      {repoAccessModeLabel(r)}
                    </span>
                  </div>
                  {r.full_name.startsWith('/') && (
                    <div className="text-xs text-faint mt-0.5 font-mono truncate">
                      {r.full_name}
                    </div>
                  )}
                  <div className="text-xs text-faint mt-0.5">
                    {r.session_count} session(s) · {r.exists_on_fs ? 'On disk' : 'Not on disk'}
                  </div>
                  <label className="mt-2 flex items-center gap-2 text-xs text-fg-muted cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-strong bg-control text-accent focus:ring-brand/50"
                      checked={r.show_in_all_sessions !== false}
                      disabled={togglingShowInAllId === r.id}
                      onChange={(e) => handleShowInAllSessionsChange(r, e.target.checked)}
                    />
                    Include in &ldquo;All sessions&rdquo; view
                  </label>
                  <RepoFixedPushBranchesControl
                    repo={r}
                    saving={savingFixedPushId === r.id}
                    onSave={handleFixedPushBranchesSave}
                  />
                </ConfigListItem>
              )}
            />
          </div>
        </SettingsSection>
      </div>

      {confirmUnlink && (
        <ConfirmModal
          title="Remove repository?"
          confirmLabel={unlinkingId !== null ? 'Removing…' : 'Remove repository'}
          variant="danger"
          loading={unlinkingId !== null}
          onConfirm={handleUnlinkConfirm}
          onCancel={handleUnlinkCancel}
        >
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            <strong className={TEXT_PRIMARY}>{confirmUnlink.full_name}</strong> will be removed from
            your account.
          </p>
          <div className={`${BANNER_WARN} rounded-lg px-3 py-2 text-sm text-warning mb-0`}>
            If you are the last user with this repository, all its sessions, worktrees, and the
            local clone will also be deleted.
          </div>
        </ConfirmModal>
      )}
    </div>
  );
}

// ─── NotificationsSection ─────────────────────────────────────────────────────

function NotificationsSection() {
  const [permission, setPermission] = useState(() => {
    if (!('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [requesting, setRequesting] = useState(false);

  const handleEnable = async () => {
    setRequesting(true);
    const result = await requestNotificationPermission();
    setPermission(result);
    setRequesting(false);
  };

  const statusLabel =
    {
      granted: 'Enabled',
      denied: 'Blocked',
      default: 'Not enabled',
      unsupported: 'Not supported by this browser',
    }[permission] ?? permission;

  const statusColor =
    {
      granted: 'text-success',
      denied: 'text-danger',
      default: 'text-fg-muted',
      unsupported: 'text-faint',
    }[permission] ?? 'text-fg-muted';

  function notificationPermissionAction() {
    if (permission === 'denied') {
      return (
        <p className="text-xs text-faint text-right max-w-[160px]">
          Unblock in browser settings to enable.
        </p>
      );
    }
    if (permission !== 'granted' && permission !== 'unsupported') {
      return (
        <button
          onClick={handleEnable}
          disabled={requesting}
          className={`${PRIMARY_BUTTON_SIZED} shrink-0`}
        >
          {requesting ? 'Requesting…' : 'Enable Notifications'}
        </button>
      );
    }
    return null;
  }

  return (
    <div>
      <SettingsTabHeader title="Notifications">
        Get alerted when sessions complete or approvals are requested, even when this tab is hidden.
      </SettingsTabHeader>

      <SettingsSection title="Browser notifications">
        <div className="flex items-center justify-between gap-4">
          <p className={`text-xs ${statusColor}`}>{statusLabel}</p>
          {notificationPermissionAction()}
        </div>
      </SettingsSection>
    </div>
  );
}

// ─── McpTab ───────────────────────────────────────────────────────────────────

function McpTab({ settings, onRefreshSettings }) {
  return (
    <div>
      <SettingsTabHeader title="MCP">
        Let external agents call this account, and add MCP servers your agents can call.
      </SettingsTabHeader>

      <div className="space-y-6">
        <McpAccessSection
          configured={Boolean(settings?.mcp_token_configured)}
          maskedToken={settings?.mcp_api_token}
          endpoint={settings?.mcp_endpoint}
          onTokenChange={onRefreshSettings}
        />
        <McpServersSection />
      </div>
    </div>
  );
}

// ─── Settings page ────────────────────────────────────────────────────────────

const TABS = [
  { id: 'agent', label: 'Agent', icon: Bot },
  { id: 'repos', label: 'Repositories', icon: GitBranch },
  { id: 'prompts', label: 'Prompts', icon: ScrollText },
  { id: 'mcp', label: 'MCP', icon: Blocks },
  { id: 'slack', label: 'Slack', icon: SlackIcon },
  { id: 'telegram', label: 'Telegram', icon: TelegramIcon },
  { id: 'secrets', label: 'Secrets', icon: KeyRound },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'account', label: 'Account', icon: User },
  { id: 'skills', label: 'Skills', icon: BookOpen },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
];

const DEFAULT_TAB = TABS[0].id;

export default function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') || DEFAULT_TAB;
  const { refreshAuth } = useAuth();
  const {
    currentUser: settings,
    loading: settingsLoading,
    error: settingsError,
    refetch: refetchSettings,
    updateCurrentUser,
  } = useCurrentUser();
  const error = settingsError?.message ?? null;

  const setTab = (tab) => setSearchParams({ tab });

  if (rawTab === 'system' || rawTab === 'docker') {
    return <Navigate to="/system" replace />;
  }
  if (rawTab === 'users') {
    return <Navigate to="/admin?tab=users" replace />;
  }
  if (rawTab === 'integrations') {
    return <Navigate to="/settings?tab=mcp" replace />;
  }

  const activeTab = TABS.some((t) => t.id === rawTab) ? rawTab : DEFAULT_TAB;

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 sm:py-8">
      <h1 className="text-xl sm:text-2xl font-bold text-fg mb-4 sm:mb-6">Settings</h1>

      <div className="flex flex-col sm:flex-row sm:items-start gap-6">
        <nav className="sm:w-52 shrink-0 flex sm:flex-col gap-1 overflow-x-auto sm:overflow-visible pb-1 sm:pb-0">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(tab.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-control-hover text-fg'
                    : 'text-faint hover:text-heading hover:bg-inset'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-accent' : 'text-faint'}`} />
                {tab.label}
              </button>
            );
          })}
        </nav>

        <div className="flex-1 min-w-0">
          {error && (
            <Alert variant="danger" className="mb-6">
              {error}
            </Alert>
          )}

          {activeTab === 'agent' && settingsLoading && !error && <LoadingState className="py-2" />}
          {activeTab === 'agent' && settings && (
            <AgentSettingsTab settings={settings} onSave={updateCurrentUser} />
          )}
          {activeTab === 'prompts' && settingsLoading && !error && (
            <LoadingState className="py-2" />
          )}
          {activeTab === 'prompts' && settings && (
            <PromptsSettingsTab settings={settings} onSave={updateCurrentUser} />
          )}
          {activeTab === 'mcp' && settingsLoading && !error && <LoadingState className="py-2" />}
          {activeTab === 'mcp' && settings && (
            <McpTab settings={settings} onRefreshSettings={refetchSettings} />
          )}
          {activeTab === 'slack' && <SlackIntegrationsSection />}
          {activeTab === 'telegram' && <TelegramIntegrationsSection />}
          {activeTab === 'repos' && settingsLoading && !error && <LoadingState className="py-2" />}
          {activeTab === 'repos' && settings && (
            <RepositoriesTab settings={settings} onSave={updateCurrentUser} />
          )}
          {activeTab === 'notifications' && <NotificationsSection />}
          {activeTab === 'secrets' && <SecretsTab />}
          {activeTab === 'account' && settingsLoading && !error && (
            <LoadingState className="py-2" />
          )}
          {activeTab === 'account' && settings && (
            <AccountSettingsTab settings={settings} refreshAuth={refreshAuth} />
          )}
          {activeTab === 'skills' && <SkillsTab />}
          {activeTab === 'plugins' && <PluginsTab />}
        </div>
      </div>
    </div>
  );
}
