import { Bot, FolderGit2 } from 'lucide-react';
import GithubIcon from './svg/GithubIcon.jsx';
import SlackIcon from './svg/SlackIcon.jsx';
import TelegramIcon from './svg/TelegramIcon.jsx';
import { useRepoContext } from '../context/RepoContext.jsx';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { repoAccessMode } from '../utils/repoDisplayName.js';
import { integrationDisplayName } from '../utils/integrationDisplay.js';

function ModeIcon({ mode, className }) {
  if (mode === 'slack') return <SlackIcon className={className} />;
  if (mode === 'telegram') return <TelegramIcon className={className} />;
  if (mode === 'global') return <Bot className={className} />;
  if (mode === 'local') return <FolderGit2 className={className} />;
  return <GithubIcon className={className} />;
}

/** Org/repo, Global, or Integration label for All Sessions lists and headers. */
export default function CardRepoBadge({
  show,
  isGlobal,
  repoFullName,
  integrationId = null,
  truncate = true,
  nowrap = false,
  className = '',
}) {
  const { uniqueLabel, repos } = useRepoContext() ?? {};
  const { getIntegrationById } = useIntegrationsContext();
  if (!show) return null;

  let mode;
  let label;
  if (integrationId != null) {
    const integration = getIntegrationById(integrationId);
    mode = integration?.type === 'slack' ? 'slack' : 'telegram';
    label = integrationDisplayName(integration);
  } else if (isGlobal) {
    mode = 'global';
    label = 'Global';
  } else {
    const repo = repos?.find((r) => r.full_name === repoFullName);
    mode = repoAccessMode(repo ?? repoFullName);
    label = uniqueLabel ? uniqueLabel(repoFullName) : repoFullName;
  }

  if (!label) return null;

  let outerClass = 'flex w-full max-w-full items-start';
  if (truncate) outerClass = 'inline-flex min-w-0 max-w-full items-center';
  else if (nowrap) outerClass = 'inline-flex shrink-0 items-center';

  let labelClass = 'min-w-0 break-words leading-snug';
  if (truncate) labelClass = 'min-w-0 truncate';
  else if (nowrap) labelClass = 'whitespace-nowrap';

  const iconClass = !nowrap && !truncate ? 'mt-0.5' : '';

  return (
    <span className={`gap-1 text-xs text-faint ${outerClass} ${className}`.trim()}>
      <ModeIcon mode={mode} className={`w-3 h-3 shrink-0 ${iconClass}`} />
      <span className={labelClass}>{label}</span>
    </span>
  );
}
