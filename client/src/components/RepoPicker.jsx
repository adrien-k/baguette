import { useMemo } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import {
  integrationIdFromScope,
  integrationScope,
  isIntegrationScope,
  isLoopsPath,
} from '@baguette/shared/session-scope.js';
import { Bot, Layers, Plus } from 'lucide-react';
import { useRepoContext, ALL_REPOS, GLOBAL_SCOPE, SHARED_SCOPE } from '../context/RepoContext.jsx';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import RepoDropdown, { repoDropdownRepoSections } from './RepoDropdown.jsx';
import GithubIcon from './svg/GithubIcon.jsx';
import IntegrationIcon from './IntegrationIcon.jsx';
import { repoDisplayName } from '../utils/repoDisplayName.js';
import { integrationDisplayName } from '../utils/integrationDisplay.js';

const ICON_CLS = 'w-3.5 h-3.5 shrink-0';

function navIcon(value) {
  if (value === ALL_REPOS || value === SHARED_SCOPE) return <Layers className={ICON_CLS} />;
  if (value === GLOBAL_SCOPE) return <Bot className={ICON_CLS} />;
  if (isIntegrationScope(value)) return <IntegrationIcon className={ICON_CLS} />;
  return <GithubIcon className={ICON_CLS} />;
}

export default function RepoPicker({
  className = '',
  includeAllSessions = true,
  includeGlobal = true,
  includeIntegrations = true,
  includeManage = true,
  navigateOnSelect = true,
  syncContext = true,
  showOrgInLabel = false,
  fullWidth = false,
  matchTriggerWidth = false,
  shrinkableTrigger = false,
  triggerClassName = '',
  value,
  onChange,
  id,
}) {
  const { repos, selectedRepo, setSelectedRepo, uniqueLabel } = useRepoContext();
  const { integrations, getIntegrationById } = useIntegrationsContext();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onLoops = isLoopsPath(pathname);

  const current = value !== undefined ? value : selectedRepo;

  const sections = useMemo(() => {
    const blocks = [];
    if (includeAllSessions) {
      blocks.push({
        options: [
          {
            value: ALL_REPOS,
            label: 'All sessions',
            icon: <Layers className={ICON_CLS} />,
          },
          {
            value: SHARED_SCOPE,
            label: 'Shared with me',
            icon: <Layers className={ICON_CLS} />,
          },
        ],
      });
    }
    if (includeGlobal) {
      blocks.push({
        options: [
          {
            value: GLOBAL_SCOPE,
            label: 'Global',
            icon: <Bot className={ICON_CLS} />,
          },
        ],
      });
    }
    if (includeIntegrations && integrations.length > 0) {
      blocks.push({
        heading: 'Integrations',
        options: integrations.map((integration) => ({
          value: integrationScope(integration.id),
          label: integrationDisplayName(integration),
          icon: <IntegrationIcon type={integration.type} className={ICON_CLS} />,
        })),
      });
    }
    blocks.push(...repoDropdownRepoSections(repos));
    return blocks;
  }, [repos, integrations, includeAllSessions, includeGlobal, includeIntegrations]);

  const selectedDisplay = useMemo(() => {
    const flat = sections.flatMap((s) => s.options);
    const hit = flat.find((o) => o.value === String(current));
    if (hit) {
      let label = hit.label;
      if (
        showOrgInLabel &&
        current &&
        current !== ALL_REPOS &&
        current !== GLOBAL_SCOPE &&
        current !== SHARED_SCOPE &&
        !isIntegrationScope(current)
      ) {
        label = uniqueLabel(current);
      }
      return { label, icon: hit.icon };
    }
    if (current === ALL_REPOS) {
      return { label: 'All sessions', icon: navIcon(ALL_REPOS) };
    }
    if (current === SHARED_SCOPE) {
      return { label: 'Shared with me', icon: navIcon(SHARED_SCOPE) };
    }
    if (current === GLOBAL_SCOPE) {
      return { label: 'Global', icon: navIcon(GLOBAL_SCOPE) };
    }
    if (isIntegrationScope(current)) {
      const integration = getIntegrationById(integrationIdFromScope(current));
      return {
        label: integrationDisplayName(integration),
        icon: <IntegrationIcon type={integration?.type} className={ICON_CLS} />,
      };
    }
    if (current) {
      const label = showOrgInLabel ? uniqueLabel(current) : repoDisplayName(current);
      return { label, icon: navIcon(current) };
    }
    return { label: 'Select repo', icon: null };
  }, [sections, current, showOrgInLabel, uniqueLabel, getIntegrationById]);

  const handleChange = (next) => {
    onChange?.(next);
    if (syncContext) setSelectedRepo(next);
    if (navigateOnSelect) {
      if (next === ALL_REPOS) navigate(onLoops ? '/loops' : '/');
      else if (next === SHARED_SCOPE) navigate(onLoops ? '/shared/loops' : '/shared');
      else if (next === GLOBAL_SCOPE) navigate(onLoops ? '/global/loops' : '/global');
      else if (isIntegrationScope(next)) {
        const integrationId = integrationIdFromScope(next);
        if (integrationId != null) navigate(`/integrations/${integrationId}`);
      } else {
        const repo = repos.find((r) => r.full_name === next);
        if (repo) navigate(onLoops ? `/repos/${repo.id}/loops` : `/repos/${repo.id}`);
      }
    }
  };

  const footer = includeManage ? (
    <Link
      to="/settings?tab=repos"
      className="flex items-center gap-2 px-3 py-2 text-sm text-fg-muted hover:text-fg hover:bg-control/50 transition-colors"
    >
      <Plus className="w-3.5 h-3.5" />
      Manage repositories
    </Link>
  ) : null;

  return (
    <RepoDropdown
      id={id}
      value={current}
      onChange={handleChange}
      sections={sections}
      footer={footer}
      selectedDisplay={selectedDisplay}
      fullWidth={fullWidth}
      matchTriggerWidth={matchTriggerWidth}
      shrinkableTrigger={shrinkableTrigger}
      triggerClassName={triggerClassName}
      className={className}
      placement="bottom-end"
    />
  );
}
