import { useState, useEffect } from 'react';
import { toastError } from '../../utils/toastError.jsx';
import { usersService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import TextInput from '../../components/TextInput.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import { DANGER_GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import ConfirmModal from '../../components/ConfirmModal.jsx';
import { TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import UserAvatar from '../../components/UserAvatar.jsx';
import { formatRelativeTime } from '../../utils/dates.js';
import { countryCodeToFlagEmoji } from '../../utils/countryFlag.js';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { USER_STATUS_APPROVED, USER_STATUS_REVOKED } from '@baguette/shared/user-status.js';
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
