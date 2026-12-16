import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, GitBranch, Pencil, CircleHelp } from 'lucide-react';
import toast from 'react-hot-toast';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { hasSessionImagePlaceholders } from '@baguette/shared/session-images.js';
import SessionMediaMarkdown from '../../components/SessionMediaMarkdown.jsx';
import { sessionsService } from '../../feathers.js';
import { useSessionImages } from '../../hooks/useSessionImages.js';
import { toastError } from '../../utils/toastError.jsx';
import CardRepoBadge from '../../components/CardRepoBadge.jsx';
import TelegramIcon from '../../components/svg/TelegramIcon.jsx';
import SlackIcon from '../../components/svg/SlackIcon.jsx';
import { useIntegrationsContext } from '../../context/IntegrationsContext.jsx';
import { useRepoContext } from '../../context/RepoContext.jsx';
import { useUserTelegramSettings } from '../../hooks/useUserTelegramSettings.js';
import { useUserIntegrationSettings } from '../../hooks/useUserIntegrationSettings.js';
import CollapsibleMarkdown from '../../components/chat/CollapsibleMarkdown.tsx';
import TextInput from '../../components/TextInput.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import PrStatusBadge from '../../components/PrStatusBadge.jsx';
import { SESSION_CONTENT_MAX_WIDTH_CLASS } from '../../components/ChatMessagesViewport.jsx';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import { CARD_MUTED_CLASS, TEXT_HEADING, TEXT_PRIMARY } from '../../utils/ui.js';
import { formatAgentSdkDisplayName } from '@baguette/shared/agent-sdk-display.js';
import { formatTokens, formatUsd, AGENT_TYPE_LABELS } from '../../utils/usageSeries.js';
import McpSessionServers from '../../components/McpSessionServers.jsx';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { isSessionOwner } from '@baguette/shared/session-sharing.js';
import Toggle from '../../components/Toggle.jsx';
import SubscriptionCard from '../../components/SubscriptionCard.jsx';

const SECTION_HEADING_CLASS = 'text-xs font-medium uppercase tracking-wide text-faint';

function DetailsCard({ label, children }) {
  return (
    <div className={`${CARD_MUTED_CLASS} p-4 sm:p-6 space-y-3`}>
      <h2 className={SECTION_HEADING_CLASS}>{label}</h2>
      {children}
    </div>
  );
}

function SlackHelp({ help }) {
  return (
    <span className="ml-1 inline-block align-middle">
      <Tooltip content={help} wrap placement="right">
        <CircleHelp size={11} aria-label={help} className="cursor-help text-faint" />
      </Tooltip>
    </span>
  );
}

function GitBranchRow({ label, value, emptyMessage }) {
  const branch = value?.trim() || '';
  const display = branch || emptyMessage || '—';
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-snug">
      <span className="w-[4.25rem] shrink-0 text-faint">{label}</span>
      <GitBranch className="w-3 h-3 shrink-0 text-faint" aria-hidden />
      <span
        className={`min-w-0 flex-1 truncate ${
          branch ? 'font-mono text-secondary' : 'text-faint italic'
        }`}
        title={branch || undefined}
      >
        {display}
      </span>
      {branch ? (
        <button
          type="button"
          onClick={() => {
            navigator.clipboard
              .writeText(branch)
              .then(() => toast.success(`${label} branch copied`))
              .catch((err) => toastError('Failed to copy', err));
          }}
          className="shrink-0 rounded p-1 text-faint hover:text-fg-muted hover:bg-control transition-colors"
          title={`Copy ${label.toLowerCase()} branch`}
          aria-label={`Copy ${label.toLowerCase()} branch`}
        >
          <Copy className="w-3 h-3" />
        </button>
      ) : (
        <span className="w-[1.625rem] shrink-0" aria-hidden />
      )}
    </div>
  );
}

function SlackCard({ session, readonly }) {
  const [slack, setSlack] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!session?.id) return undefined;
    let cancelled = false;
    sessionsService
      .sessionSlack(session.id)
      .then((data) => {
        if (!cancelled) setSlack(data);
      })
      .catch(() => {
        if (!cancelled) setSlack(null);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.id]);

  if (!slack?.linked) return null;

  const startEdit = () => {
    setDraft(slack.allowed.join(', '));
    setEditing(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const usernames = draft.split(/[\s,]+/).filter(Boolean);
      setSlack(await sessionsService.setSlackAllowedUsers({ id: session.id, usernames }));
      setEditing(false);
    } catch (err) {
      toastError('Failed to update who the Slack global session listens to', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <DetailsCard label="Slack">
      <div className="space-y-2 text-[11px] leading-snug">
        <div className="flex items-center gap-1.5">
          <span className="w-[6rem] shrink-0 text-faint">Workspace</span>
          <span className="text-secondary">{slack.workspace}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-[6rem] shrink-0 text-faint">Owner</span>
          <span className="text-secondary">
            {slack.owner ?? 'Unknown'}
            <SlackHelp help="The Baguette user this Slack global session works as. Only they can change who else it listens to." />
          </span>
        </div>
        <div className="flex items-start gap-1.5">
          <span className="w-[6rem] shrink-0 text-faint">Also listens to</span>
          {editing ? (
            <div className="min-w-0 flex-1 space-y-2">
              <TextInput
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave();
                  if (e.key === 'Escape') setEditing(false);
                }}
                disabled={saving}
                placeholder="usernames, comma separated"
                autoFocus
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className={PRIMARY_BUTTON_SIZED}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  disabled={saving}
                  className={GHOST_BUTTON_CLASS}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <span className="min-w-0 flex-1 break-words text-secondary">
                {slack.allowed.length ? slack.allowed.join(', ') : '—'}
                <SlackHelp help="Other people the owner allowed to talk to it in the threads it serves. They still need to tag the bot or say baguette. Everyone else is ignored." />
              </span>
              {!readonly && (
                <button
                  type="button"
                  onClick={startEdit}
                  className="shrink-0 rounded p-1 text-faint hover:text-fg-muted hover:bg-control transition-colors"
                  title="Edit who the Slack global session listens to"
                  aria-label="Edit who the Slack global session listens to"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </DetailsCard>
  );
}

function parseIntegrationContext(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function IntegrationDetailRow({ label, value }) {
  if (!value) return null;
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 text-[11px] leading-snug">
      <span className="w-[5.25rem] shrink-0 text-faint">{label}</span>
      <span className="min-w-0 flex-1 break-words font-mono text-secondary">{value}</span>
    </div>
  );
}

function IntegrationDetailsCard({ session, isOwner }) {
  const { getIntegrationById } = useIntegrationsContext();
  const { repos } = useRepoContext() ?? {};
  const { settings: userTelegramSettings } = useUserTelegramSettings(Boolean(isOwner));
  const { settingsByIntegrationId } = useUserIntegrationSettings(Boolean(isOwner));
  const userIntegrationSetting =
    settingsByIntegrationId.get(String(session.integration_id)) ?? null;
  const integration = getIntegrationById(session.integration_id);
  const context = useMemo(
    () => parseIntegrationContext(session.integration_context_json),
    [session.integration_context_json]
  );

  const isSlack = integration?.type === 'slack';
  const integrationName = integration?.name ?? `Integration #${session.integration_id}`;
  const botUsername = integration?.config?.bot_username;

  let chatDisplay = null;
  if (isSlack) {
    const channel = context?.channel_id ?? context?.chat_id;
    if (channel != null) chatDisplay = String(channel);
  } else if (context?.chat_title && context?.chat_id != null) {
    chatDisplay = `${context.chat_title} (${context.chat_id})`;
  } else if (context?.chat_title) {
    chatDisplay = context.chat_title;
  } else if (context?.chat_id != null) {
    chatDisplay = String(context.chat_id);
  }

  let threadDisplay = null;
  if (isSlack) {
    threadDisplay = context?.thread_ts ?? context?.message_thread_id ?? null;
  } else if (context?.message_thread_id != null) {
    threadDisplay = `#${context.message_thread_id}`;
  }

  const senderFirstName = context?.telegram_first_name ?? context?.from_display_name ?? null;
  const senderUsername = context?.telegram_username ?? context?.from_username ?? null;
  let senderDisplay = null;
  if (senderFirstName && senderUsername) {
    senderDisplay = `${senderFirstName} (@${senderUsername})`;
  } else if (senderUsername) {
    senderDisplay = `@${senderUsername}`;
  } else if (senderFirstName) {
    senderDisplay = senderFirstName;
  }

  let reposDisplay = null;
  if (isOwner) {
    const userRepoIds = userIntegrationSetting?.allowed_repo_ids;
    if (isSlack) {
      const appRepoIds = integration?.config?.allowed_repo_ids;
      const appSet =
        Array.isArray(appRepoIds) && appRepoIds.length > 0 ? new Set(appRepoIds.map(Number)) : null;
      const userSet =
        Array.isArray(userRepoIds) && userRepoIds.length > 0
          ? new Set(userRepoIds.map(Number))
          : null;
      let effectiveIds = null;
      if (appSet && userSet) {
        effectiveIds = [...appSet].filter((id) => userSet.has(id));
      } else if (appSet) {
        effectiveIds = [...appSet];
      } else if (userSet) {
        effectiveIds = [...userSet];
      }
      if (effectiveIds !== null) {
        const names = effectiveIds.map((id) => {
          const match = repos?.find((r) => String(r.id) === String(id));
          return match?.full_name ?? `#${id}`;
        });
        reposDisplay = names.length ? names.join(', ') : 'None';
      } else {
        reposDisplay = 'All repositories';
      }
    } else {
      const allowedRepoIds =
        userIntegrationSetting?.allowed_repo_ids !== undefined
          ? userIntegrationSetting.allowed_repo_ids
          : userTelegramSettings?.allowed_repo_ids;
      if (Array.isArray(allowedRepoIds) && allowedRepoIds.length > 0) {
        const names = allowedRepoIds.map((id) => {
          const match = repos?.find((r) => String(r.id) === String(id));
          return match?.full_name ?? `#${id}`;
        });
        reposDisplay = names.join(', ');
      } else if (userIntegrationSetting || userTelegramSettings) {
        reposDisplay = 'All repositories';
      }
    }
  }

  return (
    <DetailsCard label="Integration">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {isSlack ? (
          <SlackIcon className="w-4 h-4 shrink-0 text-accent" />
        ) : (
          <TelegramIcon className="w-4 h-4 shrink-0 text-accent" />
        )}
        <Link
          to={`/integrations/${session.integration_id}/sessions/${session.id}`}
          className="text-sm font-medium text-heading hover:text-accent hover:underline truncate"
        >
          {integrationName}
        </Link>
        {botUsername && <span className="text-xs font-mono text-faint">@{botUsername}</span>}
        {integration && !integration.enabled && (
          <span className="rounded border border-strong px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
            Disabled
          </span>
        )}
      </div>
      <div className="space-y-1.5 pt-1">
        <IntegrationDetailRow label={isSlack ? 'Channel' : 'Chat'} value={chatDisplay} />
        <IntegrationDetailRow label={isSlack ? 'Thread' : 'Topic'} value={threadDisplay} />
        <IntegrationDetailRow label="Sender" value={senderDisplay} />
        <IntegrationDetailRow label="Repositories" value={reposDisplay} />
      </div>
    </DetailsCard>
  );
}

function SessionDescriptionMarkdown({
  rawPrDescription,
  hasMediaPlaceholders,
  imageRows,
  session,
}) {
  if (!rawPrDescription) return <p className="text-faint">No description yet.</p>;
  if (hasMediaPlaceholders) {
    return (
      <SessionMediaMarkdown
        text={rawPrDescription}
        rows={imageRows}
        origin={typeof window !== 'undefined' ? window.location.origin : ''}
      />
    );
  }
  return (
    <CollapsibleMarkdown
      key={session.pr_number != null ? session.pr_number : `session-${session.id}`}
      previewLines={12}
      simpleToggle
    >
      {rawPrDescription}
    </CollapsibleMarkdown>
  );
}

export default function DetailsView({ session, readonly, onSessionUpdate }) {
  const { currentUser } = useCurrentUser();
  const isOwner = isSessionOwner(session, currentUser);
  const settingsLocked = readonly || !isOwner;
  const defaultTitle =
    session?.label || (isGlobalSession(session) ? 'Global session' : session?.repo_full_name) || '';
  const displayTitle = session?.label?.trim() || defaultTitle;

  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState(session?.label ?? '');
  const [saving, setSaving] = useState(false);
  const [usage, setUsage] = useState(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const rawPrDescription = session?.pr_description?.trim() ?? '';

  // Uploaded images are referenced by `{{image:<id>}}` placeholders in the
  // description; resolve them for display (Details renders the local image
  // URL while the GitHub body shows the attached asset).
  const { images: imageRows, error: imageRowsError } = useSessionImages(session?.id, {
    enabled: hasSessionImagePlaceholders(rawPrDescription),
  });

  useEffect(() => {
    if (imageRowsError) toastError('Failed to load session images', imageRowsError);
  }, [imageRowsError]);

  useEffect(() => {
    setTitle(session?.label ?? '');
    setEditingTitle(false);
  }, [session?.id, session?.label]);

  useEffect(() => {
    if (!session?.id) {
      setUsage(null);
      return;
    }
    let cancelled = false;
    setUsageLoading(true);
    sessionsService
      .sessionUsage(session.id)
      .then((data) => {
        if (!cancelled) setUsage(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setUsage(null);
          toastError('Failed to load session usage', err);
        }
      })
      .finally(() => {
        if (!cancelled) setUsageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.id]);

  const titleDirty = title.trim() !== (session?.label ?? '').trim();

  const handleSaveTitle = async () => {
    if (!session?.id || settingsLocked || !titleDirty) {
      setEditingTitle(false);
      return;
    }
    setSaving(true);
    try {
      const updated = await sessionsService.patch(session.id, {
        label: title.trim() || null,
      });
      onSessionUpdate?.(updated);
      setEditingTitle(false);
    } catch (err) {
      toastError('Failed to update session title', err);
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEdit = () => {
    setTitle(session?.label ?? '');
    setEditingTitle(false);
  };

  const hasMediaPlaceholders = hasSessionImagePlaceholders(rawPrDescription);
  const hasPr = !!(session?.pr_url || session?.pr_number != null);
  const showCost = usage?.breakdown?.some((row) => row.cost_usd > 0);

  function usageBreakdown() {
    if (usageLoading) return <p className="text-sm text-faint">Loading usage…</p>;
    if (!usage?.breakdown?.length) {
      return <p className="text-sm text-faint">No token usage recorded yet.</p>;
    }
    return (
      <>
        <p className="text-sm text-secondary">
          <span className="text-faint">Total:</span> {formatTokens(usage.totals.total_tokens)}{' '}
          tokens
          {showCost && (
            <>
              {' '}
              <span className="text-faint">·</span> {formatUsd(usage.totals.cost_usd)}
            </>
          )}
        </p>
        <div className="overflow-x-auto -mx-1 px-1">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="text-faint border-b border-line">
                <th className="py-1.5 pr-3 font-medium">Type</th>
                <th className="py-1.5 pr-3 font-medium">Model</th>
                <th className="py-1.5 pr-3 font-medium text-right">Tokens</th>
                {showCost && <th className="py-1.5 font-medium text-right">Cost</th>}
              </tr>
            </thead>
            <tbody className="text-secondary">
              {usage.breakdown.map((row) => (
                <tr
                  key={`${row.agent_type}-${row.model}-${row.agent_sdk}`}
                  className="border-b border-line/60"
                >
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {AGENT_TYPE_LABELS[row.agent_type] ?? row.agent_type}
                  </td>
                  <td className="py-2 pr-3 min-w-0">
                    <span className="block truncate max-w-[14rem] sm:max-w-none" title={row.model}>
                      {row.model}
                    </span>
                    <span className="text-faint">{formatAgentSdkDisplayName(row.agent_sdk)}</span>
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                    {formatTokens(row.total_tokens)}
                  </td>
                  {showCost && (
                    <td className="py-2 text-right tabular-nums whitespace-nowrap">
                      {row.cost_usd > 0 ? formatUsd(row.cost_usd) : '—'}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto bg-page p-4 pb-16 sm:p-6 sm:pb-20">
      <div className={`${SESSION_CONTENT_MAX_WIDTH_CLASS} space-y-4`}>
        <DetailsCard label="Description">
          <div className="space-y-3">
            {editingTitle && !settingsLocked ? (
              <div className="space-y-2">
                <TextInput
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveTitle();
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      handleCancelEdit();
                    }
                  }}
                  disabled={saving}
                  placeholder={defaultTitle}
                  autoFocus
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveTitle}
                    disabled={saving || !titleDirty}
                    className={PRIMARY_BUTTON_SIZED}
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    disabled={saving}
                    className={GHOST_BUTTON_CLASS}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2 min-w-0">
                <h1 className={`text-xl font-semibold ${TEXT_HEADING} min-w-0 break-words`}>
                  {displayTitle}
                </h1>
                {!settingsLocked && (
                  <button
                    type="button"
                    onClick={() => setEditingTitle(true)}
                    className="shrink-0 p-1.5 rounded-md text-faint hover:text-secondary hover:bg-control transition-colors"
                    aria-label="Edit session title"
                    title="Edit title"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className={`text-sm ${TEXT_PRIMARY} min-w-0`}>
            <SessionDescriptionMarkdown
              rawPrDescription={rawPrDescription}
              hasMediaPlaceholders={hasMediaPlaceholders}
              imageRows={imageRows}
              session={session}
            />
          </div>
        </DetailsCard>

        <DetailsCard label="Sharing">
          {isOwner && !readonly ? (
            <Toggle
              checked={!!session?.is_shared}
              onChange={async (next) => {
                if (!session?.id) return;
                try {
                  const updated = await sessionsService.patch(session.id, { is_shared: next });
                  onSessionUpdate?.(updated);
                } catch (err) {
                  toastError('Failed to update sharing', err);
                }
              }}
              label="Shared"
              title="Everyone on this Baguette instance can open this."
              className="gap-2"
            />
          ) : (
            <p className="text-sm text-secondary">
              {session?.is_shared
                ? `Shared${session?.owner?.username ? ` by ${session.owner.username}` : ''}`
                : 'Private'}
            </p>
          )}
        </DetailsCard>

        {session?.integration_id != null && (
          <IntegrationDetailsCard session={session} isOwner={isOwner} />
        )}

        <DetailsCard label="Git">
          <CardRepoBadge
            show
            nowrap
            isGlobal={isGlobalSession(session)}
            repoFullName={session?.repo_full_name}
          />
          {isGlobalSession(session) ? (
            <p className="text-sm text-faint">No repository branches for global sessions.</p>
          ) : (
            <>
              <div className="space-y-2 pt-1">
                <GitBranchRow label="Base" value={session?.base_branch} />
                <GitBranchRow
                  label="Remote"
                  value={session?.remote_branch}
                  emptyMessage="No remote branch"
                />
                <GitBranchRow label="Local" value={session?.local_branch} />
              </div>
              <div className="border-t border-line/60 pt-3">
                {hasPr ? (
                  <PrStatusBadge
                    status={session.pr_status}
                    prNumber={session.pr_number}
                    prUrl={session.pr_url}
                  />
                ) : (
                  <p className="text-[11px] text-faint">No pull request yet.</p>
                )}
              </div>
            </>
          )}
        </DetailsCard>

        <SlackCard session={session} readonly={settingsLocked} />

        <DetailsCard label="MCP servers">
          <McpSessionServers
            session={session}
            readonly={readonly}
            onSessionUpdate={onSessionUpdate}
          />
        </DetailsCard>

        <DetailsCard label="Usage">{usageBreakdown()}</DetailsCard>

        <SubscriptionCard
          session={session}
          locked={settingsLocked}
          onSessionUpdate={onSessionUpdate}
        />
      </div>
    </div>
  );
}
