import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, GitBranch, Pencil } from 'lucide-react';
import toast from 'react-hot-toast';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import {
  findSessionImagePlaceholders,
  hasSessionImagePlaceholders,
  interpolateSessionImagePlaceholders,
  localSessionImageUrl,
} from '@baguette/shared/session-images.js';
import { sessionsService, sessionImagesService } from '../../feathers.js';
import { toastError } from '../../utils/toastError.jsx';
import CardRepoBadge from '../../components/CardRepoBadge.jsx';
import TelegramIcon from '../../components/svg/TelegramIcon.jsx';
import { useIntegrationsContext } from '../../context/IntegrationsContext.jsx';
import { useRepoContext } from '../../context/RepoContext.jsx';
import { useUserTelegramSettings } from '../../hooks/useUserTelegramSettings.js';
import CollapsibleMarkdown from '../../components/chat/CollapsibleMarkdown.tsx';
import TextInput from '../../components/TextInput.jsx';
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
            navigator.clipboard.writeText(branch);
            toast.success(`${label} branch copied`);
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
  const integration = getIntegrationById(session.integration_id);
  const context = useMemo(
    () => parseIntegrationContext(session.integration_context_json),
    [session.integration_context_json]
  );

  const integrationName = integration?.name ?? `Integration #${session.integration_id}`;
  const botUsername = integration?.config?.bot_username;

  let chatDisplay = null;
  if (context?.chat_title && context?.chat_id != null) {
    chatDisplay = `${context.chat_title} (${context.chat_id})`;
  } else if (context?.chat_title) {
    chatDisplay = context.chat_title;
  } else if (context?.chat_id != null) {
    chatDisplay = String(context.chat_id);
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
    const allowedRepoIds = userTelegramSettings?.allowed_repo_ids;
    if (Array.isArray(allowedRepoIds) && allowedRepoIds.length > 0) {
      const names = allowedRepoIds.map((id) => {
        const match = repos?.find((r) => String(r.id) === String(id));
        return match?.full_name ?? `#${id}`;
      });
      reposDisplay = names.join(', ');
    } else if (userTelegramSettings) {
      reposDisplay = 'All repositories';
    }
  }

  return (
    <DetailsCard label="Integration">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <TelegramIcon className="w-4 h-4 shrink-0 text-accent" />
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
        <IntegrationDetailRow label="Chat" value={chatDisplay} />
        <IntegrationDetailRow
          label="Topic"
          value={context?.message_thread_id != null ? `#${context.message_thread_id}` : null}
        />
        <IntegrationDetailRow label="Sender" value={senderDisplay} />
        <IntegrationDetailRow label="Repositories" value={reposDisplay} />
      </div>
    </DetailsCard>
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
  const [imageRows, setImageRows] = useState(null);

  // Uploaded images are referenced by `{{image:<id>}}` placeholders in the
  // description; resolve them for display (Details renders the public image
  // URL while the GitHub body shows the attached asset).
  useEffect(() => {
    if (!session?.id || !hasSessionImagePlaceholders(rawPrDescription)) {
      setImageRows(null);
      return undefined;
    }
    let cancelled = false;
    sessionImagesService
      .find({ query: { session_id: session.id, $limit: 200 } })
      .then((data) => {
        if (!cancelled) setImageRows(Array.isArray(data) ? data : (data?.data ?? []));
      })
      .catch((err) => {
        if (!cancelled) {
          setImageRows(null);
          toastError('Failed to load session images', err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session?.id, rawPrDescription]);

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

  const prDescription = useMemo(() => {
    if (!rawPrDescription) return rawPrDescription;
    if (!hasSessionImagePlaceholders(rawPrDescription)) return rawPrDescription;
    const bySlug = new Set(findSessionImagePlaceholders(rawPrDescription));
    const rowsById = new Map();
    for (const row of imageRows ?? []) {
      if (bySlug.has(row.image_slug)) rowsById.set(row.image_slug, row);
    }
    return interpolateSessionImagePlaceholders(rawPrDescription, (imageSlug) => {
      const row = rowsById.get(imageSlug);
      if (!row) return null;
      return {
        url: row.github_url || localSessionImageUrl(row, window.location.origin),
        alt_text: row.alt_text,
      };
    });
  }, [rawPrDescription, imageRows]);
  const hasPr = !!(session?.pr_url || session?.pr_number != null);
  const showCost = usage?.breakdown?.some((row) => row.cost_usd > 0);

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
            {prDescription ? (
              <CollapsibleMarkdown
                key={session.pr_number != null ? session.pr_number : `session-${session.id}`}
                previewLines={12}
                simpleToggle
              >
                {prDescription}
              </CollapsibleMarkdown>
            ) : (
              <p className="text-faint">No description yet.</p>
            )}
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

        <DetailsCard label="MCP servers">
          <McpSessionServers
            session={session}
            readonly={readonly}
            onSessionUpdate={onSessionUpdate}
          />
        </DetailsCard>

        <DetailsCard label="Usage">
          {usageLoading ? (
            <p className="text-sm text-faint">Loading usage…</p>
          ) : !usage?.breakdown?.length ? (
            <p className="text-sm text-faint">No token usage recorded yet.</p>
          ) : (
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
                          <span
                            className="block truncate max-w-[14rem] sm:max-w-none"
                            title={row.model}
                          >
                            {row.model}
                          </span>
                          <span className="text-faint">
                            {formatAgentSdkDisplayName(row.agent_sdk)}
                          </span>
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
          )}
        </DetailsCard>

        <SubscriptionCard
          session={session}
          locked={settingsLocked}
          onSessionUpdate={onSessionUpdate}
        />
      </div>
    </div>
  );
}
