import { useState, useEffect, useCallback, useId, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Eye, RefreshCw } from 'lucide-react';
import { toastError } from '../../utils/toastError.jsx';
import { repoKeys } from '../../queries/keys.js';
import {
  secretsService,
  usersService,
  reposService,
  pluginsService,
  skillsService,
  slackService,
} from '../../feathers.js';
import MaskedSecretInput from '../../components/MaskedSecretInput.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import Field from '../../components/Field.jsx';
import Alert from '../../components/Alert.jsx';
import { LoadingState } from '../../components/Spinner.jsx';
import TextInput from '../../components/TextInput.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import {
  ConfigList,
  ConfigListEmpty,
  ConfigListGroup,
  ConfigListItem,
} from '../../components/ConfigList.jsx';
import {
  ConfigActionButton,
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
  TestConnectionButton,
} from '../../components/ConfigActionButtons.jsx';
import {
  DANGER_GHOST_BUTTON_CLASS,
  GHOST_BUTTON_CLASS,
  NEUTRAL_BUTTON_CLASS,
  PRIMARY_BUTTON_SIZED,
} from '../../utils/buttonStyles.js';
import ConfirmModal from '../../components/ConfirmModal.jsx';
import { BANNER_WARN, INPUT_CLASS, TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import UserAvatar from '../../components/UserAvatar.jsx';
import { formatRelativeTime } from '../../utils/dates.js';
import { countryCodeToFlagEmoji } from '../../utils/countryFlag.js';
import { repoAccessModeLabel, repoDisplayName } from '../../utils/repoDisplayName.js';
import GroupedRepositoriesList from '../../components/GroupedRepositoriesList.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useGetRepos } from '../../hooks/useGetRepos.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import Toggle from '../../components/Toggle.jsx';
import { USER_STATUS_APPROVED, USER_STATUS_REVOKED } from '@baguette/shared/user-status.js';
import {
  DEFAULT_SLACK_APP_NAME,
  buildSlackCreateAppUrl,
  buildSlackManifestYaml,
} from '@baguette/shared/slack-manifest.js';
import UserAccountActionsMenu from '../../components/UserAccountActionsMenu.jsx';
import {
  AccountStatusLabel,
  buildUserAccountActionItems,
} from '../../utils/userAccountActions.jsx';

function formatUserLastIpLine(user) {
  if (!user.last_ip) return null;
  const flag = countryCodeToFlagEmoji(user.last_ip_country);
  const ipPart = [flag, user.last_ip].filter(Boolean).join(' ');
  const rel = formatRelativeTime(user.last_seen_at);
  if (rel) return `${ipPart} · ${rel}`;
  return ipPart;
}

function SecretRow({ secret, onDelete }) {
  return (
    <ConfigListItem
      align="center"
      actions={<ConfigRemoveButton onClick={() => onDelete(secret.id)} />}
    >
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <code className="text-sm text-accent font-medium shrink-0">{secret.key}</code>
        <code className="text-sm text-fg-muted truncate hidden sm:block">{secret.safeValue}</code>
      </div>
    </ConfigListItem>
  );
}

function SecretAddForm({ title, scope, onAdded }) {
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!newKey.trim()) return;
    setSaving(true);
    try {
      await secretsService.create({
        key: newKey.trim(),
        value: newValue,
        scope,
      });
      setNewKey('');
      setNewValue('');
      onAdded();
    } catch (err) {
      toastError('Failed to add secret', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleAdd}>
      <h4 className="text-xs font-medium text-fg-muted mb-2">{title}</h4>
      <div className="flex flex-col sm:flex-row gap-3">
        <TextInput
          type="text"
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder="KEY"
          className="sm:w-40 font-mono"
        />
        <TextInput
          type="text"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
          placeholder="value"
          className="flex-1 font-mono"
        />
        <ConfigAddButton type="submit" size="md" disabled={saving || !newKey.trim()}>
          Add
        </ConfigAddButton>
      </div>
    </form>
  );
}

export function SecretsTab({ scope = 'personal' }) {
  const [variables, setVariables] = useState([]);
  const isGlobal = scope === 'global';

  const load = () => {
    secretsService
      .find()
      .then((d) => setVariables(d.data))
      .catch((err) => toastError('Failed to load secrets', err));
  };

  useEffect(load, []);

  const handleDelete = async (id) => {
    try {
      await secretsService.remove(id);
      load();
    } catch (err) {
      toastError('Failed to delete secret', err);
    }
  };

  const list = variables.filter((v) => (isGlobal ? v.user_id == null : v.user_id != null));

  return (
    <div>
      <SettingsTabHeader title="Secrets">
        {isGlobal ? (
          <>
            System-wide secrets are available in{' '}
            <code className="text-secondary">.baguette.yaml</code> config where they can be assigned
            to environment variables. Personal secrets in Settings override the same key for that
            user.
          </>
        ) : (
          <>
            Secrets are available in <code className="text-secondary">.baguette.yaml</code> config
            where they can be assigned to environment variables. Personal secrets override
            system-wide secrets with the same key.
          </>
        )}
      </SettingsTabHeader>

      <SettingsSection
        title={isGlobal ? 'System-wide secrets' : 'Personal secrets'}
        description={
          isGlobal
            ? 'Shared across all users and sessions on this Baguette instance.'
            : 'Only for your account. Same key as a system-wide secret wins for your sessions.'
        }
      >
        {list.length === 0 ? (
          <ConfigListEmpty>
            {isGlobal ? 'No system-wide secrets configured.' : 'No personal secrets yet.'}
          </ConfigListEmpty>
        ) : (
          <ConfigList>
            {list.map((v) => (
              <SecretRow key={v.id} secret={v} onDelete={handleDelete} />
            ))}
          </ConfigList>
        )}
        <SecretAddForm
          title={isGlobal ? 'Add system-wide secret' : 'Add personal secret'}
          scope={isGlobal ? 'global' : 'personal'}
          onAdded={load}
        />
      </SettingsSection>
    </div>
  );
}

export function AllRepositoriesSection() {
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const reposQuery = useQuery({
    queryKey: repoKeys.allRegistered(),
    queryFn: () => reposService.findAll({}),
  });
  const repos = Array.isArray(reposQuery.data) ? reposQuery.data : [];
  const load = reposQuery.refetch;

  useEffect(() => {
    if (!reposQuery.error) return;
    toastError('Failed to load repositories', reposQuery.error);
  }, [reposQuery.error]);

  const handleDeleteConfirm = async () => {
    if (!confirmDelete) return;
    setDeletingId(confirmDelete.id);
    try {
      await reposService.remove(confirmDelete.id);
      setConfirmDelete(null);
      load();
    } catch (err) {
      toastError('Failed to delete repository', err);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <SettingsTabHeader title="Repositories">
        Repositories registered on this instance. Deleting one removes all sessions, worktrees, and
        the clone for every user.
      </SettingsTabHeader>
      <SettingsSection
        title="All repositories"
        description="Who linked each repository, how many sessions it has, and whether the clone is on disk."
      >
        <GroupedRepositoriesList
          repos={repos}
          emptyMessage="No repositories registered"
          renderRepo={(r) => (
            <ConfigListItem
              key={r.id}
              actions={
                <ConfigRemoveButton
                  onClick={() => setConfirmDelete(r)}
                  disabled={deletingId !== null}
                >
                  Delete
                </ConfigRemoveButton>
              }
            >
              <div className="flex items-center gap-2">
                <code className="text-sm text-fg font-medium">{repoDisplayName(r.full_name)}</code>
                <span className="text-xs bg-control-hover text-secondary px-1.5 py-0.5 rounded font-mono">
                  {repoAccessModeLabel(r)}
                </span>
              </div>
              {r.full_name.startsWith('/') ? (
                <div className="text-xs text-faint mt-0.5 font-mono truncate">{r.full_name}</div>
              ) : null}
              <div className="text-xs text-faint mt-0.5">
                {r.session_count} session(s) · {r.exists_on_fs ? 'On disk' : 'Not on disk'}
              </div>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                {(r.users ?? []).length === 0 ? (
                  <span className="text-xs text-faint">No linked users</span>
                ) : (
                  (r.users ?? []).map((u) => (
                    <span
                      key={u.id}
                      className="inline-flex items-center gap-1 text-xs text-faint min-w-0"
                    >
                      {u.avatar_url ? (
                        <img src={u.avatar_url} alt="" className="w-4 h-4 rounded-full shrink-0" />
                      ) : null}
                      <span className="truncate">{u.username}</span>
                    </span>
                  ))
                )}
              </div>
            </ConfigListItem>
          )}
        />

        {confirmDelete && (
          <ConfirmModal
            title="Delete repository?"
            confirmLabel={deletingId !== null ? 'Deleting…' : 'Delete repository'}
            variant="danger"
            loading={deletingId !== null}
            onConfirm={handleDeleteConfirm}
            onCancel={() => setConfirmDelete(null)}
          >
            <p className={`${TEXT_MUTED} text-sm mb-4`}>
              <strong className={TEXT_PRIMARY}>{confirmDelete.full_name}</strong> and all its data
              will be permanently removed for all users.
            </p>
            <div className={`${BANNER_WARN} rounded-lg px-3 py-2 text-sm text-warning`}>
              This will delete all sessions linked to this repo, their worktrees, and the main
              clone. This cannot be undone.
            </div>
          </ConfirmModal>
        )}
      </SettingsSection>
    </div>
  );
}

function UserSpendBudgetFields({ user, onSaved }) {
  const [daily, setDaily] = useState(user.daily_budget_usd ?? '');
  const [monthly, setMonthly] = useState(user.monthly_budget_usd ?? '');
  const [alertPct, setAlertPct] = useState(user.budget_alert_pct ?? 80);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDaily(user.daily_budget_usd ?? '');
    setMonthly(user.monthly_budget_usd ?? '');
    setAlertPct(user.budget_alert_pct ?? 80);
  }, [user.id, user.daily_budget_usd, user.monthly_budget_usd, user.budget_alert_pct]);

  const save = async () => {
    setSaving(true);
    try {
      await usersService.patch(user.id, {
        daily_budget_usd: daily === '' ? null : Number(daily),
        monthly_budget_usd: monthly === '' ? null : Number(monthly),
        budget_alert_pct: Number(alertPct),
      });
      onSaved();
    } catch (err) {
      toastError('Failed to update spend budget', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-xs text-faint">
        Daily USD
        <TextInput
          aria-label={`Daily budget for ${user.username}`}
          type="number"
          min="0.01"
          step="0.01"
          value={daily}
          onChange={(event) => setDaily(event.target.value)}
          placeholder="No cap"
          className="w-28"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-faint">
        Monthly USD
        <TextInput
          aria-label={`Monthly budget for ${user.username}`}
          type="number"
          min="0.01"
          step="0.01"
          value={monthly}
          onChange={(event) => setMonthly(event.target.value)}
          placeholder="No cap"
          className="w-28"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-faint">
        Alert %
        <TextInput
          aria-label={`Budget alert percent for ${user.username}`}
          type="number"
          min="1"
          max="100"
          step="1"
          value={alertPct}
          onChange={(event) => setAlertPct(event.target.value)}
          className="w-20"
        />
      </label>
      <button
        type="button"
        disabled={saving}
        onClick={() => void save()}
        className={PRIMARY_BUTTON_SIZED}
      >
        {saving ? 'Saving…' : 'Save budget'}
      </button>
    </div>
  );
}

export function UsersTab() {
  const { github } = useAuth();
  const { currentUser, refetch: refetchCurrentUser } = useCurrentUser();
  const githubConfigured = Boolean(github?.configured);
  const [users, setUsers] = useState([]);
  const [inviteUsername, setInviteUsername] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteResult, setInviteResult] = useState(null);
  const [confirmTransferOwner, setConfirmTransferOwner] = useState(null);
  const [transferBusy, setTransferBusy] = useState(false);

  const load = () => {
    usersService
      .find()
      .then((d) => setUsers(d.data))
      .catch((err) => toastError('Failed to load users', err));
  };

  useEffect(load, []);

  const handleApprove = async (id) => {
    try {
      await usersService.approve(id);
      load();
    } catch (err) {
      toastError('Failed to approve user', err);
    }
  };

  const handleReject = async (id) => {
    try {
      await usersService.reject(id);
      load();
    } catch (err) {
      toastError('Failed to reject user', err);
    }
  };

  const handleSetAdmin = async (id, admin) => {
    try {
      // Feathers custom method body: POST /users with X-Service-Method: setAdmin
      await usersService.setAdmin({ id, admin });
      load();
    } catch (err) {
      toastError(admin ? 'Failed to grant admin' : 'Failed to remove admin', err);
    }
  };

  const handleTransferOwnerConfirm = async () => {
    if (!confirmTransferOwner) return;
    setTransferBusy(true);
    try {
      await usersService.transferOwner({ id: confirmTransferOwner.id });
      setConfirmTransferOwner(null);
      load();
      await refetchCurrentUser();
    } catch (err) {
      toastError('Failed to transfer ownership', err);
    } finally {
      setTransferBusy(false);
    }
  };

  const handleInvite = async (payload) => {
    setInviteBusy(true);
    try {
      const result = await usersService.invite(payload);
      setInviteResult(result);
      if (payload.username) setInviteUsername('');
      load();
    } catch (err) {
      toastError('Failed to create invite', err);
    } finally {
      setInviteBusy(false);
    }
  };

  const copyInviteUrl = async () => {
    if (!inviteResult?.invite_url) return;
    try {
      await navigator.clipboard.writeText(inviteResult.invite_url);
    } catch (err) {
      toastError('Failed to copy invite link', err);
    }
  };

  const adminCount = users.filter((u) => !!u.admin).length;

  return (
    <div>
      <SettingsTabHeader title="Users">
        People who can sign in to this Baguette instance.{' '}
        {githubConfigured
          ? 'New GitHub accounts must be approved by an admin before they can start sessions.'
          : 'Invite additional users with a one-time link; they add a passkey when they open it.'}{' '}
        Revoked users stay revoked until an admin approves them again.
      </SettingsTabHeader>

      <div className="space-y-6">
        {!githubConfigured ? (
          <SettingsSection
            title="Invite a user"
            description="The link works once. Generating a new link for the same username replaces the previous one."
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const username = inviteUsername.trim();
                if (!username) return;
                handleInvite({ username });
              }}
              className="flex flex-col sm:flex-row gap-3"
            >
              <TextInput
                value={inviteUsername}
                onChange={(e) => setInviteUsername(e.target.value)}
                placeholder="username"
                autoComplete="off"
                className="sm:w-56"
              />
              <button
                type="submit"
                disabled={inviteBusy || !inviteUsername.trim()}
                className={`${PRIMARY_BUTTON_SIZED} shrink-0`}
              >
                {inviteBusy ? 'Creating…' : 'Create invite'}
              </button>
            </form>
            {inviteResult?.invite_url ? (
              <div className="space-y-2 mt-4">
                <p className="text-xs text-warning bg-soft-accent/30 border border-warning/50 rounded-lg px-3 py-2">
                  {inviteResult.message ||
                    'Copy this invite link now — it will not be shown again.'}
                </p>
                <div className="flex gap-2 items-start">
                  <code className="flex-1 text-xs bg-control border border-strong rounded-lg px-3 py-2 text-heading break-all">
                    {inviteResult.invite_url}
                  </code>
                  <button
                    type="button"
                    onClick={copyInviteUrl}
                    className="shrink-0 text-xs bg-control-hover hover:bg-track text-fg px-3 py-2 rounded-lg"
                  >
                    Copy
                  </button>
                </div>
              </div>
            ) : null}
          </SettingsSection>
        ) : null}

        <SettingsSection title="Accounts">
          {users.length === 0 ? (
            <ConfigListEmpty>No users found.</ConfigListEmpty>
          ) : (
            <ConfigList>
              {users.map((u) => {
                const lastIpLine = formatUserLastIpLine(u);
                const isLastAdmin = !!u.admin && adminCount <= 1;
                const isOwner = !!u.owner;
                let accountStatus = 'pending';
                if (u.invite_pending) accountStatus = 'invited';
                else if (u.status === USER_STATUS_APPROVED) accountStatus = 'approved';
                else if (u.status === USER_STATUS_REVOKED) accountStatus = 'revoked';
                const actionItems = buildUserAccountActionItems({
                  accountStatus,
                  u,
                  isOwner,
                  isLastAdmin,
                  currentUserOwner: !!currentUser?.owner,
                  inviteBusy,
                  handlers: {
                    onSetAdmin: handleSetAdmin,
                    onTransferOwner: setConfirmTransferOwner,
                    onInvite: handleInvite,
                    onReject: handleReject,
                    onApprove: handleApprove,
                  },
                });
                return (
                  <ConfigListItem
                    key={u.id}
                    leading={<UserAvatar user={u} size="lg" />}
                    footer={<UserSpendBudgetFields user={u} onSaved={load} />}
                    actions={
                      <>
                        {accountStatus === 'pending' ? (
                          <>
                            <AccountStatusLabel accountStatus={accountStatus} />
                            <button
                              type="button"
                              onClick={() => handleApprove(u.id)}
                              className="text-xs bg-ok hover:bg-ok-hover text-on-solid px-2.5 py-1.5 rounded-md font-medium transition-colors"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReject(u.id)}
                              className={DANGER_GHOST_BUTTON_CLASS}
                            >
                              Reject
                            </button>
                          </>
                        ) : (
                          <AccountStatusLabel accountStatus={accountStatus} />
                        )}
                        <UserAccountActionsMenu
                          items={actionItems}
                          ariaLabel={`Actions for ${u.username}`}
                        />
                      </>
                    }
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="text-sm text-fg font-medium truncate">{u.username}</div>
                      {isOwner ? (
                        <span className="text-xs text-accent font-medium shrink-0">Owner</span>
                      ) : null}
                      {u.admin ? <span className="text-xs text-accent shrink-0">Admin</span> : null}
                    </div>
                    <div className="text-xs text-faint">
                      Joined {new Date(u.created_at).toLocaleDateString()}
                    </div>
                    {lastIpLine && (
                      <div className="text-xs text-faint font-mono truncate">{lastIpLine}</div>
                    )}
                  </ConfigListItem>
                );
              })}
            </ConfigList>
          )}
        </SettingsSection>
      </div>

      {confirmTransferOwner && (
        <ConfirmModal
          title="Transfer ownership?"
          confirmLabel={transferBusy ? 'Transferring…' : 'Transfer ownership'}
          loading={transferBusy}
          onConfirm={handleTransferOwnerConfirm}
          onCancel={() => setConfirmTransferOwner(null)}
        >
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Transfer instance ownership to{' '}
            <strong className={TEXT_PRIMARY}>{confirmTransferOwner.username}</strong>? You will
            remain an admin, and{' '}
            <strong className={TEXT_PRIMARY}>{confirmTransferOwner.username}</strong> will become
            the sole owner (and admin) with access to default system authentication.
          </p>
        </ConfirmModal>
      )}
    </div>
  );
}

function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

function SkillDefaultRow({ skill, preloadByDefault, disabled, onDefaultChange, actions = null }) {
  return (
    <ConfigListItem
      leading={
        <Toggle
          checked={preloadByDefault}
          disabled={disabled}
          onChange={(next) => onDefaultChange(skill.label, next)}
          title={
            preloadByDefault ? 'Preload by default on new sessions' : 'Enable preload by default'
          }
          aria-label={`Preload by default: ${skill.label}`}
        />
      }
      actions={actions}
    >
      <div className="text-sm text-fg font-medium">{skill.label}</div>
      <p className="text-xs text-faint mt-0.5">{skill.description}</p>
    </ConfigListItem>
  );
}

function SkillFormModal({ skill, onClose, onSaved }) {
  const labelId = useId();
  const descriptionId = useId();
  const contentId = useId();
  const isEdit = Boolean(skill?.id);
  const [label, setLabel] = useState(skill?.label ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [content, setContent] = useState(skill?.content ?? '');
  const [saving, setSaving] = useState(false);

  const canSave = Boolean(label.trim() && description.trim() && content.trim()) && !saving;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSave) return;
    const payload = {
      label: label.trim(),
      description: description.trim(),
      content: content.trim(),
    };
    setSaving(true);
    try {
      if (isEdit) {
        await skillsService.patch(skill.id, payload);
        toast.success('Saved skill');
      } else {
        await skillsService.create(payload);
        toast.success('Created skill');
      }
      onSaved();
      onClose();
    } catch (err) {
      toastError(isEdit ? 'Failed to save skill' : 'Failed to create skill', err);
    } finally {
      setSaving(false);
    }
  };

  let submitLabel = 'Create';
  if (saving) submitLabel = 'Saving…';
  else if (isEdit) submitLabel = 'Save';

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader
        title={isEdit ? 'Edit skill' : 'Add skill'}
        onClose={onClose}
        disabled={saving}
      />
      <form onSubmit={handleSubmit} className="space-y-3">
        <Field label="Label" htmlFor={labelId} className="mb-0">
          <TextInput
            id={labelId}
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Review checklist"
            autoFocus
          />
        </Field>
        <Field label="Description" htmlFor={descriptionId} className="mb-0">
          <TextInput
            id={descriptionId}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="When to use this skill"
          />
        </Field>
        <Field label="Content" htmlFor={contentId} className="mb-0">
          <textarea
            id={contentId}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Instructions the agent should follow after it loads this skill."
            className={`${INPUT_CLASS} min-h-[160px] font-mono text-xs`}
          />
        </Field>
        <ModalActions className="flex justify-end gap-2 mt-6">
          <button type="button" onClick={onClose} disabled={saving} className={GHOST_BUTTON_CLASS}>
            Cancel
          </button>
          <button type="submit" disabled={!canSave} className={PRIMARY_BUTTON_SIZED}>
            {submitLabel}
          </button>
        </ModalActions>
      </form>
    </Modal>
  );
}

export function SkillsTab() {
  const { currentUser, updateCurrentUser } = useCurrentUser();
  const [skills, setSkills] = useState([]);
  const [builtinSkills, setBuiltinSkills] = useState([]);
  const [defaultBusyLabel, setDefaultBusyLabel] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [removingId, setRemovingId] = useState(null);
  const [viewingBuiltin, setViewingBuiltin] = useState(null);
  const [viewingBuiltinLoading, setViewingBuiltinLoading] = useState(null);

  const defaultAutoLoadSkills = Array.isArray(currentUser?.default_auto_load_skills)
    ? currentUser.default_auto_load_skills
    : [];

  const load = useCallback(() => {
    skillsService
      .find()
      .then((data) => setSkills(asList(data)))
      .catch((err) => toastError('Failed to load skills', err));
    skillsService
      .listCatalog({})
      .then((res) => {
        const rows = res?.skills ?? [];
        setBuiltinSkills(rows.filter((s) => s.source === 'builtin'));
      })
      .catch(() => setBuiltinSkills([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const setSkillDefaultPreload = async (skillLabel, enabled) => {
    if (!currentUser?.id) return;
    const trimmed = String(skillLabel ?? '').trim();
    if (!trimmed) return;
    const next = enabled
      ? [...new Set([...defaultAutoLoadSkills, trimmed])]
      : defaultAutoLoadSkills.filter((l) => l !== trimmed);
    setDefaultBusyLabel(trimmed);
    try {
      const updated = await usersService.patch(currentUser.id, {
        default_auto_load_skills: next,
      });
      updateCurrentUser(updated);
    } catch (err) {
      toastError('Failed to update default skills', err);
    } finally {
      setDefaultBusyLabel(null);
    }
  };

  const openCreate = () => {
    setEditingSkill(null);
    setModalOpen(true);
  };

  const openEdit = (skill) => {
    setEditingSkill(skill);
    setModalOpen(true);
  };

  const handleViewBuiltin = async (skill) => {
    setViewingBuiltinLoading(skill.label);
    try {
      const row = await skillsService.readByLabel({ label: skill.label });
      setViewingBuiltin(row);
    } catch (err) {
      toastError('Failed to load skill', err);
    } finally {
      setViewingBuiltinLoading(null);
    }
  };

  const handleRemoveConfirm = async () => {
    if (!confirmRemove) return;
    const skill = confirmRemove;
    setRemovingId(skill.id);
    try {
      await skillsService.remove(skill.id);
      if (currentUser?.id && defaultAutoLoadSkills.includes(skill.label)) {
        const next = defaultAutoLoadSkills.filter((l) => l !== skill.label);
        const updated = await usersService.patch(currentUser.id, {
          default_auto_load_skills: next,
        });
        updateCurrentUser(updated);
      }
      setConfirmRemove(null);
      load();
    } catch (err) {
      toastError('Failed to delete skill', err);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div>
      <SettingsTabHeader title="Skills">
        Skills belong to your account; other users cannot see them. Agents can list your skills and
        load the content when its description matches the task. Use the toggle on each skill to
        preload it by default on new sessions and loops.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Your skills"
          headerAside={<ConfigAddButton onClick={openCreate}>Add skill</ConfigAddButton>}
        >
          {skills.length === 0 ? (
            <ConfigListEmpty>No skills yet.</ConfigListEmpty>
          ) : (
            <ConfigList>
              {skills.map((skill) => (
                <SkillDefaultRow
                  key={skill.id}
                  skill={skill}
                  preloadByDefault={defaultAutoLoadSkills.includes(skill.label)}
                  disabled={defaultBusyLabel === skill.label}
                  onDefaultChange={setSkillDefaultPreload}
                  actions={
                    <>
                      <ConfigEditButton onClick={() => openEdit(skill)} />
                      <ConfigRemoveButton
                        disabled={removingId !== null}
                        onClick={() => setConfirmRemove(skill)}
                      />
                    </>
                  }
                />
              ))}
            </ConfigList>
          )}
        </SettingsSection>

        <SettingsSection title="Built-in skills">
          {builtinSkills.length === 0 ? (
            <ConfigListEmpty>No built-in skills.</ConfigListEmpty>
          ) : (
            <ConfigList>
              {builtinSkills.map((skill) => (
                <SkillDefaultRow
                  key={skill.label}
                  skill={skill}
                  preloadByDefault={defaultAutoLoadSkills.includes(skill.label)}
                  disabled={defaultBusyLabel === skill.label}
                  onDefaultChange={setSkillDefaultPreload}
                  actions={
                    <ConfigActionButton
                      icon={Eye}
                      onClick={() => handleViewBuiltin(skill)}
                      disabled={viewingBuiltinLoading === skill.label}
                    >
                      {viewingBuiltinLoading === skill.label ? 'Loading…' : 'View'}
                    </ConfigActionButton>
                  }
                />
              ))}
            </ConfigList>
          )}
        </SettingsSection>
      </div>

      {modalOpen ? (
        <SkillFormModal
          skill={editingSkill}
          onClose={() => {
            setModalOpen(false);
            setEditingSkill(null);
          }}
          onSaved={load}
        />
      ) : null}

      {confirmRemove ? (
        <ConfirmModal
          title="Remove skill?"
          confirmLabel={removingId !== null ? 'Removing…' : 'Remove'}
          variant="danger"
          loading={removingId !== null}
          onConfirm={() => void handleRemoveConfirm()}
          onCancel={() => setConfirmRemove(null)}
        >
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Remove <strong className={TEXT_PRIMARY}>{confirmRemove.label}</strong>? Agents will no
            longer be able to load this skill.
          </p>
        </ConfirmModal>
      ) : null}

      {viewingBuiltin ? (
        <Modal maxWidth="max-w-2xl" padding="p-5">
          <ModalHeader title={viewingBuiltin.label} onClose={() => setViewingBuiltin(null)} />
          {viewingBuiltin.description ? (
            <p className={`${TEXT_MUTED} text-sm mb-3`}>{viewingBuiltin.description}</p>
          ) : null}
          <pre className="max-h-[min(60vh,28rem)] overflow-auto rounded-lg border border-line bg-muted/40 p-3 text-xs font-mono text-fg whitespace-pre-wrap">
            {viewingBuiltin.content}
          </pre>
          <ModalActions className="flex justify-end mt-4">
            <button
              type="button"
              onClick={() => setViewingBuiltin(null)}
              className={GHOST_BUTTON_CLASS}
            >
              Close
            </button>
          </ModalActions>
        </Modal>
      ) : null}
    </div>
  );
}

export function PluginsTab() {
  const [plugins, setPlugins] = useState([]);
  const [input, setInput] = useState('');
  const [installing, setInstalling] = useState(false);
  const [refreshingId, setRefreshingId] = useState(null);

  const load = useCallback(() => {
    pluginsService
      .find()
      .then((data) => setPlugins(Array.isArray(data) ? data : []))
      .catch((err) => toastError('Failed to load plugins', err));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleInstall = async (e) => {
    e.preventDefault();
    if (!input.trim()) return;
    setInstalling(true);
    try {
      const result = await pluginsService.create({ input: input.trim() });
      setInput('');
      load();
      const installed = result.installed?.length ?? 0;
      const skipped = result.skipped?.length ?? 0;
      if (installed > 0) {
        toast.success(
          `Installed ${installed} plugin${installed !== 1 ? 's' : ''}${skipped > 0 ? `, ${skipped} already up to date` : ''}`
        );
      } else if (skipped > 0) {
        toast.success(`All ${skipped} plugin${skipped !== 1 ? 's' : ''} already up to date`);
      }
    } catch (err) {
      toastError('Failed to install plugin', err);
    } finally {
      setInstalling(false);
    }
  };

  const handleRefresh = async (plugin) => {
    setRefreshingId(plugin.id);
    try {
      const result = await pluginsService.refresh({ id: plugin.id });
      load();
      toast.success(result.refreshed ? 'Plugin updated' : 'Already up to date');
    } catch (err) {
      toastError('Failed to refresh plugin', err);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleRemove = async (plugin) => {
    try {
      await pluginsService.remove(plugin.id);
      load();
    } catch (err) {
      toastError('Failed to remove plugin', err);
    }
  };

  const grouped = plugins.reduce((acc, p) => {
    if (!acc[p.marketplace_repo]) acc[p.marketplace_repo] = [];
    acc[p.marketplace_repo].push(p);
    return acc;
  }, {});

  return (
    <div>
      <SettingsTabHeader title="Plugins">
        Install Claude Code plugins from GitHub. Plugins are instance-wide — any approved user can
        install them, and they are available to all users when starting new sessions. Each plugin
        must contain a <code className="text-secondary">.claude-plugin/plugin.json</code> file.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Install plugin"
          description={
            <>
              Enter a GitHub URL: repo root (e.g. <code className="text-fg-muted">…/tree/main</code>
              ) or a subdirectory (e.g.{' '}
              <code className="text-fg-muted">…/tree/main/plugins/foo</code>).
            </>
          }
        >
          <form onSubmit={handleInstall} className="flex gap-2">
            <TextInput
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="https://github.com/owner/repo/tree/main"
              className="flex-1 font-mono min-w-0"
            />
            <ConfigAddButton type="submit" size="md" disabled={installing || !input.trim()}>
              {installing ? 'Installing…' : 'Install'}
            </ConfigAddButton>
          </form>
        </SettingsSection>

        <SettingsSection title="Installed plugins">
          {plugins.length === 0 ? (
            <ConfigListEmpty>No plugins installed.</ConfigListEmpty>
          ) : (
            <div className="space-y-5">
              {Object.entries(grouped).map(([marketplaceRepo, repoPlugins]) => (
                <ConfigListGroup key={marketplaceRepo} title={marketplaceRepo}>
                  {repoPlugins.map((plugin) => (
                    <ConfigListItem
                      key={plugin.id}
                      actions={
                        <>
                          <ConfigActionButton
                            icon={RefreshCw}
                            iconClassName={refreshingId === plugin.id ? 'animate-spin' : ''}
                            onClick={() => handleRefresh(plugin)}
                            disabled={refreshingId !== null}
                          >
                            {refreshingId === plugin.id ? 'Refreshing…' : 'Refresh'}
                          </ConfigActionButton>
                          <ConfigRemoveButton onClick={() => handleRemove(plugin)} />
                        </>
                      }
                    >
                      <div className="text-sm text-fg font-medium">{plugin.name}</div>
                      <div className="text-xs text-faint mt-0.5 flex items-center gap-2">
                        <code className="text-faint truncate">{plugin.plugin_path}</code>
                        {plugin.git_sha && (
                          <span className="text-faint font-mono shrink-0">
                            {plugin.git_sha.slice(0, 7)}
                          </span>
                        )}
                      </div>
                    </ConfigListItem>
                  ))}
                </ConfigListGroup>
              ))}
            </div>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}

// ─── SlackTab ─────────────────────────────────────────────────────────────────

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
          No Socket Mode app token (<code>xapp-…</code>) saved — incoming @mentions require Socket
          Mode.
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
        Connect Slack apps so people can talk to their Baguette global session from Slack (each
        person links their own Baguette account the first time) and agents can post updates.
        Instance-wide — available to every session once at least one app is saved.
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
