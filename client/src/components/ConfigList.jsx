/**
 * Shared container and row layout for configuration lists across Settings and Admin
 * (MCP servers, Slack apps, Agent configurations, Preset models, Secrets, Skills,
 * Plugins, Repositories, Passkeys, Users).
 */

export function ConfigList({ children, className = '' }) {
  return (
    <ul
      className={`divide-y divide-line rounded-lg border border-line bg-control/20 ${className}`.trim()}
    >
      {children}
    </ul>
  );
}

export function ConfigListItem({
  leading = null,
  children,
  actions = null,
  footer = null,
  align = 'start',
  dimmed = false,
  className = '',
  ...props
}) {
  const alignClass = align === 'center' ? 'items-center' : 'items-start';
  const leadingAlignClass = align === 'center' ? 'shrink-0' : 'shrink-0 pt-0.5';
  return (
    <li
      className={`px-3.5 py-3 transition-colors hover:bg-control/30 first:rounded-t-lg last:rounded-b-lg ${
        dimmed ? 'opacity-60' : ''
      } ${className}`.trim()}
      {...props}
    >
      <div className={`flex flex-wrap sm:flex-nowrap ${alignClass} justify-between gap-3`}>
        <div className={`flex min-w-0 flex-1 ${alignClass} gap-3`}>
          {leading ? <div className={leadingAlignClass}>{leading}</div> : null}
          <div className="min-w-0 flex-1">{children}</div>
        </div>
        {actions ? (
          <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">{actions}</div>
        ) : null}
      </div>
      {footer ? <div className="mt-2.5">{footer}</div> : null}
    </li>
  );
}

export function ConfigListEmpty({ children, className = '' }) {
  return (
    <div
      className={`rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-faint ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function ConfigListGroup({ title, children, className = '' }) {
  return (
    <div className={className}>
      <h4 className="text-xs font-medium uppercase tracking-wide text-faint mb-1.5">{title}</h4>
      <ConfigList>{children}</ConfigList>
    </div>
  );
}
