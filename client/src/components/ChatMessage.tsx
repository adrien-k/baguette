import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  ChatMessageView,
  MessageViewMeta,
  TypedMessageView,
} from '@baguette/shared/session-messages.ts';
import {
  hasSessionImagePlaceholders,
  resolveSessionImagePlaceholders,
} from '@baguette/shared/session-images.js';
import { useSessionImages } from '../hooks/useSessionImages.js';
import UserMessageContent, { userMessagePlainText } from './chat/UserMessageContent.tsx';
import CollapsibleMarkdown from './chat/CollapsibleMarkdown.tsx';
import ThinkingBlock from './chat/ThinkingBlock.tsx';
import ToolCallBlock from './chat/ToolCallBlock.tsx';
import BaguetteBlock from './chat/BaguetteBlock.tsx';
import PlanReviewBlock from './chat/PlanReviewBlock.tsx';
import AskUserAnswerBlock from './chat/AskUserAnswerBlock.tsx';
import GitPushOutcomeBlock from './chat/GitPushOutcomeBlock.tsx';
import CopyButton from './chat/CopyButton.tsx';
import {
  isHumanUserMessage,
  isLoopUserMessage,
  isMcpUserMessage,
} from '@baguette/shared/turn-model.js';
import { isSlackUserMessage } from '@baguette/shared/slack-user-message.js';
import { hasHumanUserReplyAfter } from '@baguette/shared/running-tools.js';
import InjectedUserTurnBlock from './chat/InjectedUserTurnBlock.jsx';
import McpAgentBlock from './chat/McpAgentBlock.tsx';
import SlackBlock from './chat/SlackBlock.tsx';
import MessageTimestamp from './chat/MessageTimestamp.tsx';
import MessageTurnModelBadge from './chat/MessageTurnModelBadge.jsx';
import TurnErrorMessage from './chat/TurnErrorMessage.tsx';
import UsageLimitNotice, { isUsageLimitStatus } from './chat/UsageLimitNotice.tsx';
import AutoPushFailedNotice from './chat/AutoPushFailedNotice.tsx';
import { useCurrentUser } from '../context/CurrentUserContext.jsx';
import UserAvatar from './UserAvatar.jsx';

function UserAuthorLabel({
  author,
}: {
  author?: { id?: number; username?: string; avatar_url?: string | null } | null;
}) {
  const { currentUser } = useCurrentUser();
  const isSelf =
    author?.id != null && currentUser?.id != null && String(author.id) === String(currentUser.id);
  if (!author || isSelf) {
    return <span className="shrink-0">You</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <UserAvatar user={author} size="sm" />
      <span className="truncate">{author.username}</span>
    </span>
  );
}

export type ChatMessageProps = {
  message: ChatMessageView;
  isLatestMessage?: boolean;
  sessionPath?: string | null;
  sessionId?: number | null;
  agentName?: string;
  messageIndex: number | null;
  allMessages: ChatMessageView[] | null;
  pinnedToolDockIds?: Set<string>;
  agents?: Array<{
    id: number;
    ref?: number;
    name?: string;
    agent_type?: string;
    status?: string;
  }>;
  onSelectAgent?: (agent: {
    id: number;
    ref?: number;
    name?: string;
    agent_type?: string;
    status?: string;
  }) => void;
  tasks?: Array<{
    id: number;
    label?: string | null;
    task_key?: string | null;
    status?: string;
    command?: string;
  }>;
  onSelectTask?: (taskId: number) => void;
  readonly?: boolean;
};

function UserMessageModelBadge({
  message,
}: {
  message: MessageViewMeta & {
    model?: string | null;
    model_params?: unknown;
  };
}) {
  return (
    <MessageTurnModelBadge
      model={message.model}
      modelParams={message.model_params}
      agentConfigId={message.agent_config_id}
      className="text-faint font-normal text-xs text-right"
    />
  );
}

function TypedUserMessage({
  message,
  sessionId = null,
}: {
  message: TypedMessageView & { type: 'user' };
  sessionId?: number | null;
}) {
  const [searchParams] = useSearchParams();
  const isBaguette = message.source === 'baguette' || message.subtype === 'baguette';
  if (isBaguette) {
    return <BaguetteBlock message={message} sessionId={sessionId} />;
  }

  if (isLoopUserMessage(message)) {
    return <InjectedUserTurnBlock label="Loop" defaultTitle="Loop run" message={message} />;
  }

  if (isMcpUserMessage(message)) {
    return <McpAgentBlock message={message} sessionId={sessionId} />;
  }

  if (message.subtype === 'ask_user_answer') {
    const answers = (message as { answers?: { question?: string; value?: string }[] }).answers;
    const userText = userMessagePlainText(message);
    return (
      <div className="group bg-control rounded-lg p-3 sm:p-4 border border-strong ml-4 sm:ml-8">
        <div className="text-xs text-success mb-1 font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <UserAuthorLabel author={message.author} />
            {message.created_at && (
              <MessageTimestamp
                createdAt={message.created_at}
                className="text-faint font-normal shrink-0"
              />
            )}
          </div>
          <UserMessageModelBadge message={message} />
        </div>
        <AskUserAnswerBlock answers={answers} fallbackText={userText} />
      </div>
    );
  }

  if (isSlackUserMessage(message)) {
    return <SlackBlock message={message} />;
  }

  if (message.subtype === 'git_push_outcome') {
    const payload = message as {
      outcome?: 'pushed' | 'canceled' | 'failed';
      error?: string;
      target_branch?: string | null;
      source_branch?: string | null;
    };
    const userText = userMessagePlainText(message);
    return (
      <div className="group bg-control rounded-lg p-3 sm:p-4 border border-strong ml-4 sm:ml-8">
        <div className="text-xs text-muted mb-1 font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <UserAuthorLabel author={message.author} />
            {message.created_at && (
              <MessageTimestamp
                createdAt={message.created_at}
                className="text-faint font-normal shrink-0"
              />
            )}
          </div>
          <UserMessageModelBadge message={message} />
        </div>
        <GitPushOutcomeBlock
          outcome={payload.outcome ?? null}
          error={payload.error}
          targetBranch={payload.target_branch}
          sourceBranch={payload.source_branch}
          fallbackText={userText}
        />
      </div>
    );
  }

  const userText = userMessagePlainText(message);
  const highlightId = message.id != null ? `session-message-${message.id}` : undefined;
  const highlighted = highlightId != null && searchParams.get('message') === String(message.id);
  return (
    <div
      id={highlightId}
      className={`group bg-control rounded-lg p-3 sm:p-4 border ml-4 sm:ml-8 ${
        highlighted ? 'border-brand ring-2 ring-brand/40' : 'border-strong'
      }`}
    >
      <div className="text-xs text-success mb-1 font-medium flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <UserAuthorLabel author={message.author} />
          {message.created_at && (
            <MessageTimestamp
              createdAt={message.created_at}
              className="text-faint font-normal shrink-0"
            />
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 min-w-0">
          {isHumanUserMessage(message) && <UserMessageModelBadge message={message} />}
          {userText && <CopyButton text={userText} />}
        </div>
      </div>
      <UserMessageContent
        content={message.content}
        message={(message as { message?: { content?: unknown } }).message}
      />
    </div>
  );
}

function SystemMessage({
  message,
  sessionId,
  userReplied,
  readonly,
}: {
  message: TypedMessageView & { type: 'system' };
  sessionId?: number | null;
  userReplied?: boolean;
  readonly?: boolean;
}) {
  if (message.subtype === 'prompt') return null;

  if (message.subtype === 'thinking_tokens') {
    const tokens = message.estimated_tokens ?? 0;
    return (
      <div className="text-xs text-faint text-center py-1">
        Thinking… ~{tokens.toLocaleString()} tokens
      </div>
    );
  }

  if (message.subtype === 'task') {
    return (
      <div className="text-xs text-faint text-center py-1">
        {message.task_status ? (
          <span className="text-faint mr-1">[{message.task_status}]</span>
        ) : null}
        {message.text}
      </div>
    );
  }

  if (message.subtype === 'request') {
    return (
      <div className="text-xs text-accent/80 text-center py-1">
        Agent is awaiting your input or approval
      </div>
    );
  }

  if (message.subtype === 'init') {
    return <div className="text-xs text-faint text-center py-1">Session started</div>;
  }

  if (message.subtype === 'carried_assistant') {
    return (
      <div className="mx-4 sm:mx-8 rounded-lg border border-dashed border-line bg-nav px-3 py-2 text-center text-xs text-faint">
        Previous assistant message
      </div>
    );
  }

  if (message.subtype === 'status' && message.auto_push_failed) {
    return (
      <AutoPushFailedNotice
        error={message.auto_push_error ?? message.status}
        conflict={message.auto_push_conflict}
        mergedPr={message.auto_push_merged_pr}
        sessionId={sessionId}
        agentId={message.agent_id}
        userReplied={userReplied}
        readonly={readonly}
      />
    );
  }

  if (message.subtype === 'status' && message.status && message.usage_limit_resume_at) {
    return <UsageLimitNotice status={message.status} resumeAt={message.usage_limit_resume_at} />;
  }

  if (message.subtype === 'status' && message.status && isUsageLimitStatus(message.status)) {
    return <UsageLimitNotice status={message.status} />;
  }

  if (message.subtype === 'status' && message.status) {
    return <div className="text-xs text-faint text-center py-1">{message.status}</div>;
  }

  const label =
    message.summary ||
    message.description ||
    message.text ||
    message.status ||
    message.subtype ||
    '';
  return <div className="text-xs text-faint text-center py-1">{label}</div>;
}

function ResolvedSessionImageMarkdown({
  sessionId,
  text,
}: {
  sessionId: number | string;
  text: string;
}) {
  const { images } = useSessionImages(sessionId);
  const resolved = useMemo(
    () => resolveSessionImagePlaceholders(text, images, window.location.origin),
    [text, images]
  );
  return <CollapsibleMarkdown>{resolved}</CollapsibleMarkdown>;
}

function AssistantMessageMarkdown({
  sessionId,
  text,
}: {
  sessionId?: number | string | null;
  text: string;
}) {
  if (sessionId != null && hasSessionImagePlaceholders(text)) {
    return <ResolvedSessionImageMarkdown sessionId={sessionId} text={text} />;
  }
  return <CollapsibleMarkdown>{text}</CollapsibleMarkdown>;
}

function TypedMessage(
  props: Omit<ChatMessageProps, 'message'> & { message: TypedMessageView; userReplied: boolean }
) {
  const {
    message,
    isLatestMessage,
    sessionPath,
    sessionId,
    agentName = 'Agent',
    pinnedToolDockIds,
    userReplied,
    agents,
    onSelectAgent,
    tasks,
    onSelectTask,
    readonly,
  } = props;
  switch (message.type) {
    case 'plan':
      return (
        <PlanReviewBlock
          markdown={message.markdown}
          sessionId={sessionId}
          agentId={message.agent_id}
          userReplied={userReplied}
        />
      );

    case 'tool_call': {
      const call = message as TypedMessageView & { call_id?: string | null };
      if (pinnedToolDockIds?.has(call.call_id ?? `tool-${message.id}`)) return null;
      return (
        <ToolCallBlock
          message={message}
          sessionPath={sessionPath}
          sessionId={sessionId ?? undefined}
          userReplied={userReplied}
          agents={agents}
          onSelectAgent={onSelectAgent}
          tasks={tasks}
          onSelectTask={onSelectTask}
        />
      );
    }

    case 'assistant': {
      const firstTextBlockIndex = message.blocks.findIndex((b) => b.type === 'text');
      return (
        <div className="space-y-2">
          {message.blocks.map((block, i) => {
            if (block.type === 'text') {
              return (
                <div key={i} className="group bg-nav rounded-lg p-3 sm:p-4 border border-line">
                  <div className="text-xs text-info mb-1 font-medium flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="shrink-0">{agentName}</span>
                      {i === firstTextBlockIndex && message.created_at && (
                        <MessageTimestamp
                          createdAt={message.created_at}
                          className="text-faint font-normal shrink-0"
                        />
                      )}
                    </div>
                    <CopyButton text={block.text} />
                  </div>
                  <AssistantMessageMarkdown
                    key={`${message.id}-${i}`}
                    sessionId={sessionId}
                    text={block.text}
                  />
                </div>
              );
            }
            if (block.type === 'thinking') {
              return <ThinkingBlock key={i} block={block} isLatestMessage={isLatestMessage} />;
            }
            return null;
          })}
        </div>
      );
    }

    case 'user':
      return <TypedUserMessage message={message} sessionId={sessionId} />;

    case 'turn_result': {
      const isError = message.status === 'error';
      if (isError && message.error_message) {
        return (
          <div className="flex justify-center px-2">
            <TurnErrorMessage errorMessage={message.error_message} />
          </div>
        );
      }
      return (
        <div className="text-center text-xs opacity-70 text-success">
          <span className="font-medium">Completed</span>
        </div>
      );
    }

    case 'system':
      return (
        <SystemMessage
          message={message}
          sessionId={sessionId}
          userReplied={userReplied}
          readonly={readonly}
        />
      );

    default:
      return null;
  }
}

export default function ChatMessage(props: ChatMessageProps) {
  const { message, messageIndex, allMessages } = props;

  if (message.type === 'tool_result_carrier') {
    return null;
  }

  const userReplied =
    allMessages != null && messageIndex != null
      ? hasHumanUserReplyAfter(allMessages, messageIndex)
      : false;

  return (
    <TypedMessage {...props} message={message as TypedMessageView} userReplied={userReplied} />
  );
}
