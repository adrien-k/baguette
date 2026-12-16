import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, HelpCircle, RefreshCw } from 'lucide-react';
import { DEFAULT_USAGE_LIMIT_ACTION } from '../../utils/usageLimitActions.jsx';
import GithubIcon from '../svg/GithubIcon.jsx';
import Tooltip from '../Tooltip.jsx';
import SearchableSelect from '../SearchableSelect/index.jsx';
import SkillPreloadSelect from '../SkillPreloadSelect.jsx';
import RepoPicker from '../RepoPicker.jsx';
import Toggle from '../Toggle.jsx';
import UsageLimitActionSelect from '../UsageLimitActionSelect.jsx';
import UsageLimitInput from '../UsageLimitInput.jsx';
import TextInput from '../TextInput.jsx';

function parseRepoFullName(full) {
  if (!full) return { owner: '', name: '' };
  const i = full.indexOf('/');
  if (i === -1) return { owner: full, name: '' };
  return { owner: full.slice(0, i), name: full.slice(i + 1) };
}

function skillPreloadHelp(isLoop) {
  if (isLoop) {
    return 'Inject selected skills into the agent system prompt for every turn in sessions this loop starts.';
  }
  return 'Inject selected skills into the agent system prompt for every turn in this session.';
}

function scopeGridClass(allowRepoChoice, isGlobal) {
  if (allowRepoChoice && !isGlobal) return 'grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-3';
  return 'grid grid-cols-1 gap-3 sm:gap-4';
}

function branchColumnClass(allowRepoChoice) {
  if (allowRepoChoice) return 'min-w-0 space-y-2 sm:col-span-2';
  return 'min-w-0 space-y-2';
}

function refreshIconClass(clearingCache) {
  if (clearingCache) return 'w-3.5 h-3.5 animate-spin';
  return 'w-3.5 h-3.5';
}

function countLabel(count, singular, plural) {
  if (count === 1) return `${count} ${singular}`;
  return `${count} ${plural}`;
}

function countEnabledMcp(mcpCatalog, mcpEnabled) {
  if (!Array.isArray(mcpCatalog)) return 0;
  return mcpCatalog.filter((server) => Boolean(mcpEnabled?.[String(server.id)])).length;
}

function usageLimitSummary(action, text, defaultAction) {
  const trimmed = String(text ?? '').trim();
  if (trimmed) return `Overage: $${trimmed}`;
  const baseline = defaultAction || DEFAULT_USAGE_LIMIT_ACTION;
  if (action && action !== baseline) return `Usage: ${action}`;
  return null;
}

function loopHasAdvancedOverrides(loop) {
  if (!loop || typeof loop !== 'object') return false;
  if (loop.is_shared) return true;
  const action = loop.usage_limit_action ?? DEFAULT_USAGE_LIMIT_ACTION;
  if (action !== DEFAULT_USAGE_LIMIT_ACTION) return true;
  if (loop.usage_limit != null && String(loop.usage_limit).trim() !== '') return true;
  if (Array.isArray(loop.auto_load_skills) && loop.auto_load_skills.length > 0) return true;
  if (String(loop.branch_name ?? '').trim()) return true;
  if (Array.isArray(loop.plugins) && loop.plugins.length > 0) return true;
  const mcp = loop.mcp_servers;
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) return false;
  return Object.values(mcp).some((enabled) => Boolean(enabled));
}

function disclosureStartsOpen(defaultExpanded, editingLoop) {
  if (typeof defaultExpanded === 'boolean') return defaultExpanded;
  if (!editingLoop) return false;
  return loopHasAdvancedOverrides(editingLoop);
}

function DisclosureChevron({ expanded }) {
  if (expanded) {
    return <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
  return <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
}

function advancedSummaryLabels({
  isShared,
  usageLimitAction,
  usageLimitText,
  defaultUsageLimitAction,
  selectedAutoLoadSkills,
  showBranchNameField,
  branchName,
  mcpCatalog,
  mcpEnabled,
  selectedPlugins,
}) {
  const labels = [];
  if (isShared) labels.push('Shared');
  const usage = usageLimitSummary(usageLimitAction, usageLimitText, defaultUsageLimitAction);
  if (usage) labels.push(usage);
  const skillCount = Array.isArray(selectedAutoLoadSkills) ? selectedAutoLoadSkills.length : 0;
  if (skillCount > 0) labels.push(countLabel(skillCount, 'skill', 'skills'));
  const branch = String(branchName ?? '').trim();
  if (showBranchNameField && branch) labels.push(`Branch: ${branch}`);
  const mcpCount = countEnabledMcp(mcpCatalog, mcpEnabled);
  if (mcpCount > 0) labels.push(countLabel(mcpCount, 'MCP server', 'MCP servers'));
  const pluginCount = Array.isArray(selectedPlugins) ? selectedPlugins.length : 0;
  if (pluginCount > 0) labels.push(countLabel(pluginCount, 'plugin', 'plugins'));
  return labels;
}

function BuilderScopeFields({
  allowRepoChoice,
  isGlobal,
  targetScope,
  setTargetScopeFromUser,
  branch,
  setBranch,
  branches,
  loadingBranches,
  repoFullName,
  clearCacheAndReload,
  clearingCache,
}) {
  const repositoryId = useId();
  const branchId = useId();
  if (!allowRepoChoice && isGlobal) return null;
  const { owner: repoOwner, name: repoName } = parseRepoFullName(repoFullName);
  return (
    <div className={scopeGridClass(allowRepoChoice, isGlobal)}>
      {allowRepoChoice && (
        <div className="min-w-0">
          <label htmlFor={repositoryId} className="mb-1 block text-sm font-medium text-heading">
            Repository
          </label>
          <RepoPicker
            id={repositoryId}
            includeAllSessions={false}
            includeIntegrations={false}
            includeManage
            navigateOnSelect={false}
            syncContext={false}
            showOrgInLabel
            fullWidth
            matchTriggerWidth
            triggerClassName="bg-control border border-strong rounded-md px-3 py-2 text-fg hover:text-fg justify-between focus:outline-none focus:ring-2 focus:ring-brand/50 focus:border-transparent"
            value={targetScope}
            onChange={setTargetScopeFromUser}
          />
        </div>
      )}

      {!isGlobal && (
        <div className={branchColumnClass(allowRepoChoice)}>
          <div>
            <label htmlFor={branchId} className="mb-1 block text-sm font-medium text-heading">
              Branch
            </label>
            <div className="flex min-w-0 items-center gap-2">
              <div className="min-w-0 flex-1">
                <SearchableSelect
                  id={branchId}
                  value={branch}
                  onChange={setBranch}
                  options={branches}
                  loading={loadingBranches}
                  disabled={!repoFullName}
                  placeholder="Search branches..."
                  loadingText="Loading branches..."
                  emptyText="No branches found"
                  disabledText="Select a repository first"
                />
              </div>
              <button
                type="button"
                onClick={() => clearCacheAndReload()}
                disabled={!repoFullName || loadingBranches || clearingCache}
                title="Clear cache and reload branches"
                aria-label="Clear cache and reload branches"
                className="shrink-0 self-start px-1 py-2.5 text-sm leading-none text-faint hover:text-secondary disabled:opacity-40"
              >
                <RefreshCw className={refreshIconClass(clearingCache)} aria-hidden="true" />
              </button>
            </div>
          </div>
          {!allowRepoChoice && (
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-faint">
              <GithubIcon className="h-3.5 w-3.5 shrink-0 opacity-80" />
              {repoFullName ? (
                <span className="min-w-0 truncate">
                  <span className="text-faint">{repoOwner}</span>
                  <span className="text-faint"> / </span>
                  <span className="text-fg-muted">{repoName}</span>
                </span>
              ) : (
                <span className="text-faint">No repository selected</span>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function BuilderOptionsFields({
  isShared,
  setIsShared,
  loopReadOnly,
  isLoop,
  loopToggles,
  singleSessionPanel,
  usageLimitAction,
  setUsageLimitAction,
  usageLimitText,
  setUsageLimitText,
  skillCatalog,
  selectedAutoLoadSkills,
  setSelectedAutoLoadSkills,
  showBranchNameField,
  branchName,
  setBranchName,
  hasMcpOrPlugins,
  mcpCatalog,
  mcpEnabled,
  setMcpEnabled,
  availablePlugins,
  selectedPlugins,
  setSelectedPlugins,
  editingLoop = null,
  defaultExpanded,
  defaultUsageLimitAction = DEFAULT_USAGE_LIMIT_ACTION,
}) {
  const usageActionId = useId();
  const usageLimitId = useId();
  const skillsId = useId();
  const branchNameId = useId();
  const panelId = useId();
  const editingLoopId = editingLoop?.id ?? null;
  const [expanded, setExpanded] = useState(() =>
    disclosureStartsOpen(defaultExpanded, editingLoop)
  );
  const trackedDisclosure = useRef({ loopId: editingLoopId, defaultExpanded });

  useEffect(() => {
    const loopChanged = trackedDisclosure.current.loopId !== editingLoopId;
    const overrideChanged = trackedDisclosure.current.defaultExpanded !== defaultExpanded;
    trackedDisclosure.current = { loopId: editingLoopId, defaultExpanded };
    if (!loopChanged && !overrideChanged) return;
    setExpanded(disclosureStartsOpen(defaultExpanded, editingLoop));
  }, [editingLoopId, defaultExpanded, editingLoop]);

  const summaryLabels = advancedSummaryLabels({
    isShared,
    usageLimitAction,
    usageLimitText,
    defaultUsageLimitAction,
    selectedAutoLoadSkills,
    showBranchNameField,
    branchName,
    mcpCatalog,
    mcpEnabled,
    selectedPlugins,
  });
  const showLoopRow = Boolean(loopToggles) || Boolean(singleSessionPanel);

  return (
    <>
      {showLoopRow ? (
        <div className="space-y-4 border-t border-line pt-4">
          {loopToggles ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{loopToggles}</div>
          ) : null}
          {singleSessionPanel}
        </div>
      ) : null}
      <div className="space-y-4 border-t border-line pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((open) => !open)}
            className="flex items-center gap-1.5 text-sm font-medium text-heading hover:text-fg"
          >
            <DisclosureChevron expanded={expanded} />
            Advanced options
          </button>
          {expanded
            ? null
            : summaryLabels.map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center rounded-full border border-strong bg-control px-2 py-0.5 text-xs text-secondary"
                >
                  {label}
                </span>
              ))}
        </div>
        <div id={panelId} hidden={!expanded} className="space-y-4">
          <div className="flex items-center gap-2">
            <Toggle
              checked={isShared}
              onChange={setIsShared}
              disabled={loopReadOnly}
              label="Shared"
              className="gap-2"
            />
            <Tooltip
              content={
                <span className="block max-w-xs whitespace-normal leading-relaxed">
                  On: everyone on this Baguette instance can open this {isLoop ? 'loop' : 'session'}
                  .
                  <br />
                  Off: only you can access it.
                </span>
              }
            >
              <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
            </Tooltip>
          </div>
          <div>
            <label
              htmlFor={usageActionId}
              className="block text-sm font-medium text-secondary mb-1"
            >
              When a usage limit is reached
            </label>
            <UsageLimitActionSelect
              id={usageActionId}
              value={usageLimitAction}
              onChange={setUsageLimitAction}
            />
          </div>
          {usageLimitAction === 'continue' && (
            <div>
              <label
                htmlFor={usageLimitId}
                className="block text-sm font-medium text-secondary mb-1"
              >
                Overage Usage limit{' '}
                <span className="text-faint font-normal">
                  (USD of credits this session may spend — empty for unlimited)
                </span>
              </label>
              <UsageLimitInput
                id={usageLimitId}
                value={usageLimitText}
                onChange={setUsageLimitText}
              />
            </div>
          )}
          {skillCatalog.length > 0 ? (
            <div>
              <label htmlFor={skillsId} className="block text-sm font-medium text-secondary mb-1.5">
                Preload skills
              </label>
              <p className="text-xs text-faint mb-2">{skillPreloadHelp(isLoop)}</p>
              <SkillPreloadSelect
                id={skillsId}
                skills={skillCatalog}
                value={selectedAutoLoadSkills}
                onChange={setSelectedAutoLoadSkills}
                disabled={loopReadOnly}
              />
            </div>
          ) : null}
          {showBranchNameField && (
            <div>
              <label
                htmlFor={branchNameId}
                className="block text-sm font-medium text-secondary mb-1"
              >
                New branch name{' '}
                <span className="text-faint font-normal">(optional, auto-generated if empty)</span>
              </label>
              <TextInput
                id={branchNameId}
                type="text"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="my-feature-branch"
                className="focus:border-transparent"
              />
            </div>
          )}
          {hasMcpOrPlugins && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              {mcpCatalog.length > 0 && (
                <div className="sm:col-span-2">
                  <fieldset className="m-0 min-w-0 border-0 p-0">
                    <legend className="mb-1.5 block text-sm font-medium text-secondary">
                      MCP servers
                    </legend>
                    <div className="space-y-1.5">
                      {mcpCatalog.map((server) => (
                        <label
                          key={server.id}
                          className="flex cursor-pointer items-start gap-2 rounded-md border border-strong/80 bg-control/40 px-3 py-2"
                        >
                          <input
                            type="checkbox"
                            checked={!!mcpEnabled[String(server.id)]}
                            onChange={(e) =>
                              setMcpEnabled((prev) => ({
                                ...prev,
                                [String(server.id)]: e.target.checked,
                              }))
                            }
                            className="mt-0.5 rounded border-strong text-accent focus:ring-brand/50"
                          />
                          <span className="text-sm text-secondary leading-tight">
                            <span className="font-medium text-heading">{server.name}</span>
                            <span className="block text-xs font-normal text-faint mt-0.5">
                              {server.url}
                              {server.transport === 'sse' ? ' · not attached on Pi' : ''}
                            </span>
                            {server.description ? (
                              <span className="block text-xs font-normal text-secondary mt-0.5 whitespace-pre-wrap">
                                {server.description}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              )}
              {availablePlugins.length > 0 && (
                <div className="sm:col-span-2">
                  <fieldset className="m-0 min-w-0 border-0 p-0">
                    <legend className="mb-1.5 block text-sm font-medium text-secondary">
                      Plugins
                    </legend>
                    <div className="space-y-1.5">
                      {availablePlugins.map((plugin) => (
                        <label
                          key={plugin.id}
                          className="flex cursor-pointer items-start gap-2 rounded-md border border-strong/80 bg-control/40 px-3 py-2"
                        >
                          <input
                            type="checkbox"
                            checked={selectedPlugins.includes(plugin.id)}
                            onChange={(e) =>
                              setSelectedPlugins((prev) =>
                                e.target.checked
                                  ? [...prev, plugin.id]
                                  : prev.filter((id) => id !== plugin.id)
                              )
                            }
                            className="mt-0.5 rounded border-strong text-accent focus:ring-brand/50"
                          />
                          <span className="text-sm text-secondary leading-tight">
                            <span className="font-medium text-heading">{plugin.name}</span>
                            <span className="block text-xs font-normal text-faint mt-0.5">
                              {plugin.marketplace_repo} · {plugin.plugin_path}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** Repository/branch row (`section="scope"`) or the Options block (`section="options"`). */
export default function BuilderAdvancedOptions(props) {
  if (props.section === 'scope') return <BuilderScopeFields {...props} />;
  if (props.section === 'options') return <BuilderOptionsFields {...props} />;
  return null;
}
