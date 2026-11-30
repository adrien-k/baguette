import { Link } from 'react-router-dom';
import type { McpMessageSender } from '@baguette/shared/message-types.ts';
import { sessionHref } from '@baguette/shared/session-scope.js';
import { isMcpMessageSender } from '@baguette/shared/mcp-message-sender.js';

function settingsHref(sender: { settings_tab?: string }) {
  const tab = sender.settings_tab ?? 'integrations';
  return `/settings?tab=${tab}`;
}

function SessionSourceLink({
  sender,
  sameSession,
}: {
  sender: Extract<McpMessageSender, { kind: 'session' }>;
  sameSession: boolean;
}) {
  const sessionPath = sessionHref({
    id: sender.session_id,
    is_global: sender.is_global,
    repo_id: sender.repo_id,
  });
  const agentHref =
    sender.agent_id != null ? `${sessionPath}?agent=${sender.agent_id}&view=chat` : null;

  if (sameSession) {
    if (!sender.agent_name || !agentHref) return null;
    return (
      <Link to={agentHref} className="text-secondary hover:underline truncate max-w-[10rem]">
        {sender.agent_name}
      </Link>
    );
  }

  return (
    <>
      <Link to={sessionPath} className="text-secondary hover:underline truncate max-w-[14rem]">
        {sender.session_label}
      </Link>
      {sender.agent_name && agentHref ? (
        <>
          <span aria-hidden> · </span>
          <Link to={agentHref} className="text-secondary hover:underline truncate max-w-[10rem]">
            {sender.agent_name}
          </Link>
        </>
      ) : null}
    </>
  );
}

export default function McpAgentSourceSubtitle({
  sender,
  prefix = 'From',
  currentSessionId = null,
  className = 'pl-5 sm:pl-0 sm:ml-[1.375rem]',
}: {
  sender?: McpMessageSender | null;
  prefix?: 'From' | 'To';
  currentSessionId?: number | null;
  className?: string;
}) {
  if (!isMcpMessageSender(sender)) return null;

  const sameSession =
    sender.kind === 'session' &&
    currentSessionId != null &&
    Number(currentSessionId) === sender.session_id;
  if (sameSession && !(sender.agent_name && sender.agent_id != null)) {
    return null;
  }

  return (
    <div
      className={`text-[11px] text-faint font-normal flex flex-wrap items-center gap-x-1 gap-y-0.5 -mt-0.5 mb-1 ${className}`.trim()}
    >
      <span className="shrink-0">{prefix}</span>
      {sender.kind === 'external' ? (
        <Link to={settingsHref(sender)} className="text-secondary hover:underline">
          {sender.label}
        </Link>
      ) : (
        <SessionSourceLink sender={sender} sameSession={sameSession} />
      )}
    </div>
  );
}
