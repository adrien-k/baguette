import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquare, Plus, Repeat, Search, X } from 'lucide-react';
import MiniLoopEntry from '../../components/MiniLoopEntry.jsx';
import MiniSessionEntry from '../../components/MiniSessionEntry.jsx';
import MiniIntegrationGroup from '../../components/MiniIntegrationGroup.jsx';
import SessionListFiltersMenu from '../../components/SessionListFiltersMenu.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import { LIST_SCOPE_MINE, LIST_SCOPE_SHARED } from '@baguette/shared/session-sharing.js';
import { groupSessionsByIntegration } from './sessionListDisplay.js';

const HEADER_ICON_BUTTON_CLASS =
  'flex h-8 w-8 md:h-7 md:w-7 items-center justify-center rounded-md transition-colors';

function SidebarSessionEntry({
  session,
  inIntegrationGroup = false,
  mobilePreferListForHighlight,
  isNewSessionRoute,
  routeSessionId,
  suppressOpenSessionUnread,
  listScope,
  routeAgentId,
  autoExpandId,
  isMobileList,
  onAddBuilder,
  showAddBuilder,
}) {
  return (
    <MiniSessionEntry
      session={session}
      inIntegrationGroup={inIntegrationGroup}
      currentId={mobilePreferListForHighlight || isNewSessionRoute ? null : routeSessionId}
      suppressUnreadWhenOpen={
        String(session.id) === String(routeSessionId) && suppressOpenSessionUnread
      }
      listScope={listScope}
      routeAgentId={routeAgentId}
      autoExpandId={autoExpandId}
      isMobileList={isMobileList}
      onAddBuilder={onAddBuilder}
      showAddBuilder={showAddBuilder}
    />
  );
}

export default function SessionListRail({
  sessionsSidebarElRef,
  mobilePreferList,
  sessionsSidebarResizing,
  showSidebar,
  isSidebarOpen,
  sessionsSidebarWidth,
  isSidebarOpenForResize,
  onSessionsSidebarResizeStart,
  homeUrl,
  loopsHomeUrl,
  isLoopsView,
  isIntegrationRoute = false,
  highlightNewCreate,
  onNewLoop,
  onNewSession,
  loopsLoaded,
  loops,
  routeLoopId,
  isNewLoopRoute,
  mobilePreferListForHighlight,
  reloadLoops,
  onDeleteLoop,
  sidebarSessions,
  routeSessionId,
  routeAgentId,
  autoExpandId = null,
  isMobileList = false,
  isNewSessionRoute,
  suppressOpenSessionUnread,
  hasMoreSessions,
  sessionsLength,
  onLoadMoreSessions,
  listScope = LIST_SCOPE_MINE,
  onAddBuilder = null,
  showAddBuilder = false,
  sessionListFilters = null,
  sessionListSearchQ = '',
  sessionsLoading = false,
  groupIntegrations = false,
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [manualIntegrationExpanded, setManualIntegrationExpanded] = useState({});
  const searchInputRef = useRef(null);
  const highlightSessionId =
    mobilePreferListForHighlight || isNewSessionRoute ? null : routeSessionId;

  const sessionListItems = useMemo(() => {
    if (!groupIntegrations) {
      return sidebarSessions.map((session) => ({ type: 'session', session }));
    }
    return groupSessionsByIntegration(sidebarSessions);
  }, [groupIntegrations, sidebarSessions]);

  const sidebarSessionEntryProps = {
    mobilePreferListForHighlight,
    isNewSessionRoute,
    routeSessionId,
    suppressOpenSessionUnread,
    listScope,
    routeAgentId,
    autoExpandId,
    isMobileList,
    onAddBuilder,
    showAddBuilder,
  };

  const canSearchSessions = !isLoopsView && !isIntegrationRoute && Boolean(sessionListFilters);
  const hasSearchText = Boolean(sessionListFilters?.searchText);
  const hasActiveSearch = Boolean(sessionListSearchQ?.trim());
  const hasActiveListFilter = Boolean(
    sessionListFilters?.hideBots ||
    sessionListFilters?.hideLoops ||
    sessionListFilters?.hideArchived
  );
  const searchVisible = canSearchSessions && (searchOpen || hasSearchText);

  useEffect(() => {
    if (searchOpen && canSearchSessions) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen, canSearchSessions]);

  useEffect(() => {
    setManualIntegrationExpanded({});
  }, [highlightSessionId, autoExpandId, sessionListSearchQ]);

  const handleResetFilters = () => {
    sessionListFilters?.setHideBots?.(false);
    sessionListFilters?.setHideLoops?.(false);
    sessionListFilters?.setHideArchived?.(false);
  };

  const handleToggleSearch = () => {
    if (searchVisible) {
      if (sessionListFilters?.searchText) {
        sessionListFilters.setSearchText('');
      }
      setSearchOpen(false);
      return;
    }
    setSearchOpen(true);
  };

  const handleClearOrCloseSearch = () => {
    if (sessionListFilters?.searchText) {
      sessionListFilters.setSearchText('');
      searchInputRef.current?.focus();
      return;
    }
    setSearchOpen(false);
  };

  const tabs = isIntegrationRoute
    ? [{ to: homeUrl, label: 'Sessions', active: true, icon: MessageSquare }]
    : [
        { to: homeUrl, label: 'Sessions', active: !isLoopsView, icon: MessageSquare },
        { to: loopsHomeUrl, label: 'Loops', active: isLoopsView, icon: Repeat },
      ];

  const createLabel = isLoopsView ? 'New loop' : 'New session';
  const createButtonClass = highlightNewCreate
    ? 'bg-brand/15 text-accent'
    : 'text-heading hover:bg-control-hover hover:text-fg';
  const searchButtonClass = searchVisible
    ? 'bg-control-hover text-fg'
    : 'text-faint hover:bg-control-hover/60 hover:text-secondary';

  return (
    <div
      ref={sessionsSidebarElRef}
      data-testid="session-list-rail"
      className={`${mobilePreferList ? 'flex w-full flex-1 md:w-auto md:flex-none' : 'hidden'} md:block relative shrink-0 min-h-0 overflow-hidden border-r border-line bg-nav ${
        sessionsSidebarResizing ? '' : 'transition-[width] duration-300 ease-in-out'
      } ${showSidebar === false ? 'md:w-0 md:border-r-0' : ''}`}
      style={
        isSidebarOpen && !mobilePreferList
          ? {
              width: 'var(--sessions-sidebar-w)',
              '--sessions-sidebar-w': `${sessionsSidebarWidth}px`,
            }
          : undefined
      }
    >
      {isSidebarOpenForResize && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sessions list"
          onPointerDown={onSessionsSidebarResizeStart}
          className="absolute right-0 top-0 bottom-0 z-10 w-1.5 translate-x-1/2 cursor-col-resize touch-none hover:bg-brand/50 active:bg-brand/70"
        />
      )}
      <div className="@container flex h-full min-h-0 w-full flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-1 border-b border-line bg-nav px-2">
          <div className="flex min-w-0 items-center gap-1" role="tablist" aria-label="Workspace">
            {tabs.map(({ to, label, active, icon: TabIcon }) => (
              <Link
                key={label}
                to={to}
                role="tab"
                aria-selected={active}
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-2 py-2.5 md:py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-brand text-accent'
                    : 'border-transparent text-faint hover:text-heading'
                }`}
              >
                {TabIcon && (
                  <TabIcon
                    className="hidden @[290px]:inline-block w-3.5 h-3.5 shrink-0"
                    aria-hidden
                  />
                )}
                {label}
              </Link>
            ))}
          </div>
          {!isIntegrationRoute && (
            <div className="flex shrink-0 items-center gap-0.5">
              {canSearchSessions && (
                <Tooltip
                  content={searchVisible ? 'Close search' : 'Search sessions'}
                  placement="bottom"
                >
                  <button
                    type="button"
                    onClick={handleToggleSearch}
                    aria-label="Search sessions"
                    aria-expanded={searchVisible}
                    className={`${HEADER_ICON_BUTTON_CLASS} ${searchButtonClass}`}
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden />
                  </button>
                </Tooltip>
              )}
              {canSearchSessions && (
                <SessionListFiltersMenu filters={sessionListFilters} placement="bottom-end" />
              )}
              <Tooltip content={createLabel} placement="bottom">
                <button
                  type="button"
                  onClick={isLoopsView ? onNewLoop : onNewSession}
                  aria-label={createLabel}
                  className={`${HEADER_ICON_BUTTON_CLASS} ${createButtonClass}`}
                >
                  <Plus className="w-4 h-4" aria-hidden />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
        {searchVisible && (
          <div className="shrink-0 border-b border-line bg-nav px-2 py-1.5">
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-faint"
                aria-hidden
              />
              <input
                ref={searchInputRef}
                type="text"
                value={sessionListFilters.searchText}
                onChange={(e) => sessionListFilters.setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    handleClearOrCloseSearch();
                  }
                }}
                placeholder="Search sessions…"
                className="h-8 md:h-7 w-full rounded-md border border-line bg-page/80 pl-8 pr-7 text-xs text-fg placeholder:text-faint focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                aria-label="Search sessions by name"
              />
              <button
                type="button"
                onClick={handleClearOrCloseSearch}
                aria-label={hasSearchText ? 'Clear search' : 'Close search'}
                className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-faint transition-colors hover:bg-control-hover hover:text-fg"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </div>
          </div>
        )}
        <div className="flex-1 overflow-auto min-h-0">
          {isLoopsView ? (
            <>
              {loopsLoaded && !loops.length && (
                <p className="px-3 py-4 text-xs text-faint text-center">
                  {listScope === LIST_SCOPE_SHARED
                    ? 'No loops shared with you.'
                    : 'No loops configured.'}
                </p>
              )}
              {!loopsLoaded && loops.length === 0 && (
                <p className="px-3 py-4 text-xs text-faint text-center">Loading loops…</p>
              )}
              {loops.map((loop) => (
                <MiniLoopEntry
                  key={loop.id}
                  loop={loop}
                  currentLoopId={
                    mobilePreferListForHighlight || isNewLoopRoute ? null : routeLoopId
                  }
                  onToggle={reloadLoops}
                  onDelete={onDeleteLoop}
                  listScope={listScope}
                />
              ))}
            </>
          ) : (
            <>
              {sidebarSessions.length === 0 && listScope === LIST_SCOPE_SHARED && (
                <p className="px-3 py-4 text-xs text-faint text-center">
                  No sessions shared with you.
                </p>
              )}
              {sidebarSessions.length === 0 && isIntegrationRoute && (
                <p className="px-3 py-4 text-xs text-faint text-center">
                  No sessions from this integration yet.
                </p>
              )}
              {!sessionsLoading &&
                sidebarSessions.length === 0 &&
                hasActiveSearch &&
                listScope !== LIST_SCOPE_SHARED &&
                !isIntegrationRoute && (
                  <p className="px-3 py-4 text-xs text-faint text-center">
                    No sessions match your search.
                  </p>
                )}
              {!sessionsLoading &&
                sidebarSessions.length === 0 &&
                !hasActiveSearch &&
                hasActiveListFilter &&
                listScope !== LIST_SCOPE_SHARED &&
                !isIntegrationRoute && (
                  <div className="px-3 py-5 text-center space-y-2">
                    <p className="text-xs text-faint">No sessions match the active filters.</p>
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="inline-flex items-center rounded-md border border-strong bg-control px-2.5 py-1 text-[11px] font-medium text-heading transition-colors hover:bg-control-hover"
                    >
                      Reset filters
                    </button>
                  </div>
                )}
              {sessionListItems.map((item) => {
                if (item.type === 'integration') {
                  const groupKey = String(item.integrationId);
                  const containsCurrent = item.sessions.some(
                    (s) => highlightSessionId != null && String(s.id) === String(highlightSessionId)
                  );
                  const matchesAutoExpand =
                    isMobileList &&
                    item.sessions.some((s) => String(s.id) === String(autoExpandId));
                  const defaultExpanded = hasActiveSearch || containsCurrent || matchesAutoExpand;
                  const isExpanded = manualIntegrationExpanded[groupKey] ?? defaultExpanded;
                  return (
                    <MiniIntegrationGroup
                      key={`integration-${item.integrationId}`}
                      integrationId={item.integrationId}
                      sessions={item.sessions}
                      expanded={isExpanded}
                      containsCurrent={containsCurrent}
                      routeSessionId={routeSessionId}
                      suppressOpenSessionUnread={suppressOpenSessionUnread}
                      onToggle={() =>
                        setManualIntegrationExpanded((prev) => ({
                          ...prev,
                          [groupKey]: !isExpanded,
                        }))
                      }
                    >
                      {item.sessions.map((s) => (
                        <SidebarSessionEntry
                          key={s.id}
                          session={s}
                          inIntegrationGroup
                          {...sidebarSessionEntryProps}
                        />
                      ))}
                    </MiniIntegrationGroup>
                  );
                }
                return (
                  <SidebarSessionEntry
                    key={item.session.id}
                    session={item.session}
                    {...sidebarSessionEntryProps}
                  />
                );
              })}
              {hasMoreSessions && sessionsLength > 0 && (
                <button
                  onClick={onLoadMoreSessions}
                  className="w-full px-3 py-2 text-xs text-faint hover:text-fg-muted transition-colors text-left"
                >
                  Load more
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
