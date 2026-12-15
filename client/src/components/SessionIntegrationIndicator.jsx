import { Link } from 'react-router-dom';
import IntegrationIcon from './IntegrationIcon.jsx';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { integrationDisplayName } from '../utils/integrationDisplay.js';

const SESSION_INTEGRATION_ICON_CLASS = 'w-3 h-3 shrink-0 text-secondary';

const BADGE_CLASS =
  'inline-flex items-center gap-1 shrink-0 rounded border border-strong px-1.5 py-0.5 text-[10px] font-medium text-secondary';

export function SessionIntegrationIcon({ integrationId, className = '' }) {
  const { getIntegrationById } = useIntegrationsContext();
  const integration = integrationId != null ? getIntegrationById(integrationId) : null;
  const label = integrationDisplayName(integration);

  return (
    <span
      title={`Started via ${label}`}
      className="inline-flex shrink-0 items-center"
      data-testid="session-integration-icon"
    >
      <IntegrationIcon
        type={integration?.type}
        className={`${SESSION_INTEGRATION_ICON_CLASS} ${className}`.trim()}
      />
    </span>
  );
}

/** Session list / header badge for integration-originated sessions. Pass `to` to link to the integration filter. */
export function SessionIntegrationBadge({ integrationId, to }) {
  const { getIntegrationById } = useIntegrationsContext();
  const integration = integrationId != null ? getIntegrationById(integrationId) : null;
  const label = integrationDisplayName(integration);
  const className = to
    ? `${BADGE_CLASS} hover:bg-control/80 hover:border-faint transition-colors`
    : BADGE_CLASS;
  const title = to ? `Filter by ${label}` : `Started via ${label}`;
  const content = (
    <>
      <IntegrationIcon type={integration?.type} className="w-3 h-3 shrink-0" />
      <span className="truncate max-w-[10rem]">{label}</span>
    </>
  );

  if (to) {
    return (
      <Link to={to} title={title} className={className} data-testid="session-integration-badge">
        {content}
      </Link>
    );
  }
  return (
    <span title={title} className={className} data-testid="session-integration-badge">
      {content}
    </span>
  );
}
