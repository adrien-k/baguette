import { ArrowDownLeft, Bot } from 'lucide-react';
import type { McpMessageSender } from '@baguette/shared/message-types.ts';
import { isMcpMessageSender } from '@baguette/shared/mcp-message-sender.js';
import CollapsibleMarkdown from './CollapsibleMarkdown.tsx';
import CopyButton from './CopyButton.tsx';
import InjectedUserTurnBlock from './InjectedUserTurnBlock.jsx';
import McpAgentSourceSubtitle from './McpAgentSourceSubtitle.tsx';
import MessageTimestamp from './MessageTimestamp.tsx';
import MessageTurnModelBadge from './MessageTurnModelBadge.jsx';

/**
 * A `user` message Baguette wrote on the session's behalf — typed rows carry a
 * flat `content` string. Cross-session observer notifications include `mcp_sender`
 * and render with an MCP-style layout linking back to the source session/agent.
 */
export default function BaguetteBlock({
  message,
  sessionId = null,
}: {
  message: {
    title?: string | null;
    content?: string;
    created_at?: string | null;
    model?: string | null;
    model_params?: unknown;
    agent_config_id?: number | null;
    mcp_sender?: McpMessageSender | null;
  };
  sessionId?: number | null;
}) {
  if (!isMcpMessageSender(message.mcp_sender)) {
    return <InjectedUserTurnBlock label="Baguette" defaultTitle="Baguette" message={message} />;
  }

  const content = typeof message.content === 'string' ? message.content : '';

  return (
    <div className="group bg-soft-accent/20 rounded-lg p-3 sm:p-4 border border-brand/40 ml-4 sm:ml-8">
      <div className="text-xs text-accent mb-0.5 font-medium flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-0.5 shrink-0 text-accent" aria-hidden>
          <Bot className="w-3.5 h-3.5" />
          <ArrowDownLeft className="w-3 h-3" />
        </span>
        <span className="shrink-0">Baguette</span>
        {message.created_at && (
          <MessageTimestamp createdAt={message.created_at} className="text-faint font-normal" />
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          <MessageTurnModelBadge
            model={message.model}
            modelParams={message.model_params}
            agentConfigId={message.agent_config_id}
            className="text-faint font-normal text-xs"
          />
          {content ? <CopyButton text={content} /> : null}
        </span>
      </div>
      <McpAgentSourceSubtitle
        sender={message.mcp_sender}
        prefix="From"
        currentSessionId={sessionId}
        className="pl-7 sm:pl-0 sm:ml-[2.125rem]"
      />
      <CollapsibleMarkdown hardBreaks>{content}</CollapsibleMarkdown>
    </div>
  );
}
