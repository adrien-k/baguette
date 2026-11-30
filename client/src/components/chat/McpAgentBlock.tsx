import { ArrowDownLeft, Bot } from 'lucide-react';
import type { McpMessageSender } from '@baguette/shared/message-types.ts';
import MarkdownContent from '../MarkdownContent.jsx';
import CopyButton from './CopyButton.tsx';
import MessageTimestamp from './MessageTimestamp.tsx';
import MessageTurnModelBadge from './MessageTurnModelBadge.jsx';
import McpAgentSourceSubtitle from './McpAgentSourceSubtitle.tsx';

type McpUserMessage = {
  content?: string;
  created_at?: string | null;
  model?: string | null;
  model_params?: unknown;
  agent_config_id?: number | null;
  mcp_sender?: McpMessageSender;
};

/** User message injected via Baguette MCP (`source` / `subtype` `mcp`). */
export default function McpAgentBlock({
  message,
  sessionId = null,
}: {
  message: McpUserMessage;
  sessionId?: number | null;
}) {
  const userText = message.content ?? '';

  return (
    <div className="group bg-merged/10 dark:bg-merged/25 rounded-lg p-3 sm:p-4 border border-merged/45 ml-4 sm:ml-8">
      <div className="text-xs text-merged mb-0.5 font-medium flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-0.5 shrink-0 text-merged" aria-hidden>
          <Bot className="w-3.5 h-3.5" />
          <ArrowDownLeft className="w-3 h-3" />
        </span>
        <span>MCP Agent</span>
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
          {userText ? <CopyButton text={userText} /> : null}
        </span>
      </div>
      <McpAgentSourceSubtitle
        sender={message.mcp_sender}
        prefix="From"
        currentSessionId={sessionId}
        className="pl-7 sm:pl-0 sm:ml-[2.125rem]"
      />
      <MarkdownContent hardBreaks>{userText}</MarkdownContent>
    </div>
  );
}
