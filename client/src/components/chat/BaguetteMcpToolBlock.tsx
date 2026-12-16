import { ChevronDown, Download, File as FileIcon } from 'lucide-react';
import { Spinner } from '../Spinner.jsx';
import { useState, useMemo } from 'react';
import Modal from '../Modal.jsx';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useFilterRoutes } from '../../hooks/useFilterRoutes.js';
import MarkdownContent from '../MarkdownContent.jsx';
import { ansiToHtml } from '../../utils/ansi.js';
import { splitPreviewLines } from '../../utils/chatContentPreview.js';
import QuietToolBlock, { hasToolInput, formatToolInput } from './QuietToolBlock.tsx';
import ShowPlanBlock from './ShowPlanBlock.tsx';
import SessionTodoToolBlock from './SessionTodoToolBlock.tsx';
import AskUserQuestionBlock from './AskUserQuestionBlock.tsx';
import SubagentMcpToolBlock from './SubagentMcpToolBlock.tsx';
import TaskMcpToolBlock from './TaskMcpToolBlock.tsx';
import ConfigureMcpServerBlock from './ConfigureMcpServerBlock.tsx';
import RequestMcpServerToolBlock from './RequestMcpServerToolBlock.jsx';
import GitPushToolBlock from './GitPushToolBlock.tsx';
import McpSessionActionApprovalBlock from './McpSessionActionApprovalBlock.tsx';
import CreateSessionToolBlock from './CreateSessionToolBlock.jsx';
import CreateAgentMessageBlock from './CreateAgentMessageBlock.tsx';
import { parseMcpJsonResult, type McpResultData } from '../../utils/parseMcpJsonResult.ts';
import { formatSessionFileSize } from '@baguette/shared/session-files.js';
import { flattenMcpToolArgs } from '../../../../shared/unwrap-mcp-meta-tool.js';

const ISSUE_SEVERITY_CLASS: Record<string, string> = {
  critical: 'bg-danger/15 text-danger border-danger/35',
  high: 'bg-warning/15 text-warning border-warning/35',
  medium: 'bg-brand/15 text-warning border-brand/35',
  low: 'bg-control/80 text-fg-muted border-strong/80',
};

/** Block-local view of a baguette/mcp tool call: plain data, no message-shape coupling. */
export type McpBlockData = {
  result?: unknown;
  isError?: boolean;
  input?: Record<string, unknown>;
};

function PrUpsertBlock({
  title,
  body,
  result,
  isError,
}: {
  title?: string;
  body?: string;
  result?: unknown;
  isError?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = result == null;
  const { preview: previewBody, remaining } = splitPreviewLines(body ?? '');

  return (
    <div
      className={`bg-inset/50 rounded-lg border overflow-hidden ${isError ? 'border-danger/60' : 'border-info/50'}`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center justify-between px-3 sm:px-4 py-2 text-left hover:bg-control/50 transition-colors gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-accent text-xs font-mono shrink-0">Pull Request</span>
          {isError && (
            <span className="shrink-0 text-danger text-xs font-medium bg-soft-danger px-1.5 py-0.5 rounded">
              error
            </span>
          )}
          <span className="text-fg text-xs font-semibold truncate">{title}</span>
        </div>
        {isRunning ? (
          <Spinner size="sm" />
        ) : (
          <ChevronDown
            className={`w-4 h-4 text-faint shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        )}
      </button>
      {!expanded && body && (
        <div className="px-3 sm:px-4 pb-2 text-xs text-faint">
          <MarkdownContent>{previewBody}</MarkdownContent>
          {remaining > 0 && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  setExpanded(true);
                }
              }}
              className="text-faint hover:text-fg-muted transition-colors mt-1 font-mono cursor-pointer"
            >
              &hellip; {remaining} more line{remaining !== 1 ? 's' : ''}
            </span>
          )}
        </div>
      )}
      {expanded && (
        <div className="px-3 sm:px-4 py-3 border-t border-line text-xs space-y-3">
          <div className="text-fg-muted">
            <MarkdownContent>{body ?? ''}</MarkdownContent>
          </div>
          {result != null && isError && (
            <div>
              <div className="font-medium mb-1 text-danger">Error</div>
              <pre className="whitespace-pre-wrap overflow-auto max-h-80 rounded p-2 text-danger bg-soft-danger/60">
                {typeof result === 'string' ? result : JSON.stringify(result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function mcpHeaderTrailing(isRunning: boolean, openTo: string | null) {
  if (isRunning) {
    return <Spinner size="sm" />;
  }
  if (openTo) {
    return (
      <Link to={openTo} className="text-accent text-xs font-medium shrink-0 hover:underline">
        Open
      </Link>
    );
  }
  return null;
}

function CreateIssueBlock({ block }: { block: McpBlockData }) {
  const { short_id } = useParams();
  const { sessionUrl } = useFilterRoutes();
  const [searchParams] = useSearchParams();
  const mcpResult = parseMcpJsonResult(block.result);
  const issue = mcpResult?.issue;
  const severity = (issue?.severity ?? block.input?.severity) as string | undefined;
  const title = (issue?.title ?? block.input?.title ?? '(no title)') as string;
  const issueRef = issue?.ref;
  const isRunning = block.result == null;
  const isError = Boolean(block.isError || mcpResult?.ok === false);

  const panel = searchParams.get('panel');
  const openTo = useMemo(() => {
    if (!short_id) return null;
    const params = new URLSearchParams();
    params.set('view', 'review');
    if (panel) params.set('panel', panel);
    const hash = issueRef != null ? `#issue-${issueRef}` : '';
    return `${sessionUrl(short_id)}?${params.toString()}${hash}`;
  }, [short_id, sessionUrl, panel, issueRef]);

  return (
    <div
      className={`bg-inset/50 rounded-lg border overflow-hidden ${isError ? 'border-danger/60' : 'border-line'}`}
    >
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2 min-w-0">
        <span className="text-accent text-xs font-mono shrink-0">Issue</span>
        {severity ? (
          <span
            className={`inline-flex items-center justify-center h-5 shrink-0 rounded-md border px-1.5 text-[10px] uppercase tracking-wide ${ISSUE_SEVERITY_CLASS[severity] || ISSUE_SEVERITY_CLASS.low}`}
          >
            {severity}
          </span>
        ) : null}
        {isError && (
          <span className="shrink-0 text-danger text-xs font-medium bg-soft-danger px-1.5 py-0.5 rounded">
            error
          </span>
        )}
        <span className="text-fg text-xs font-semibold truncate min-w-0 flex-1">{title}</span>
        {mcpHeaderTrailing(isRunning, openTo)}
      </div>
      {isError && block.result != null && (
        <div className="px-3 sm:px-4 pb-2">
          <pre className="whitespace-pre-wrap overflow-auto max-h-40 rounded p-2 text-danger bg-soft-danger/60 text-xs">
            {typeof block.result === 'string'
              ? block.result
              : JSON.stringify(block.result, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

// ─── UploadImageBlock ─────────────────────────────────────────────────────────

function UploadImageBlock({
  block,
  mcpResult,
}: {
  block: McpBlockData;
  mcpResult: McpResultData | null;
}) {
  const [open, setOpen] = useState(false);
  const imageUrl = mcpResult?.url as string | undefined;
  const altText = (block.input?.altText as string | undefined) ?? 'uploaded image';
  const filePath = block.input?.filePath as string | undefined;
  const detail = filePath ?? (imageUrl ? 'uploaded' : undefined);

  const close = () => setOpen(false);

  return (
    <>
      <QuietToolBlock
        label="UploadImage"
        detail={detail}
        isError={block.isError}
        result={block.result}
        input={block.input}
      />
      {imageUrl ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="block mt-1 ml-3 rounded border border-strong overflow-hidden hover:border-faint transition-colors cursor-zoom-in bg-inset/30"
        >
          <img src={imageUrl} alt={altText} className="max-w-xs max-h-48 object-contain" />
        </button>
      ) : null}
      {open && imageUrl ? (
        <Modal
          ariaLabel={altText}
          onClose={close}
          onBackdropClick={close}
          fullScreen
          stageClassName="flex h-full min-h-full items-center justify-center p-4 sm:p-8"
          backdropClassName="bg-black/85"
          panelClassName="relative flex items-center justify-center max-w-full max-h-full bg-transparent shadow-none overflow-visible"
        >
          <button
            type="button"
            onClick={close}
            aria-label="Close image preview"
            className="fixed top-4 right-4 text-on-solid/80 hover:text-on-solid text-sm font-mono z-10"
          >
            ✕ close
          </button>
          <img
            src={imageUrl}
            alt={altText}
            className="max-w-full max-h-full object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </Modal>
      ) : null}
    </>
  );
}

// ─── ReadTaskOutputBlock ─────────────────────────────────────────────────────

function ReadTaskOutputBlock({ block }: { block: McpBlockData }) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = block.result == null;

  let parsed: Record<string, unknown> | null = null;
  try {
    if (block.result == null) parsed = null;
    else if (typeof block.result === 'string') {
      parsed = JSON.parse(block.result) as Record<string, unknown>;
    } else parsed = block.result as Record<string, unknown>;
  } catch {
    /* ignore */
  }

  const taskId = block.input?.taskId ?? parsed?.taskId;
  const taskIdLabel = taskId != null ? `#${String(taskId)}` : null;
  const logsHtml = useMemo(() => {
    const rawLog = parsed?.log;
    const rawLines = parsed?.lines;
    let text = '';
    if (rawLog != null) text = String(rawLog);
    else if (Array.isArray(rawLines)) text = (rawLines as string[]).join('\n');
    return text ? ansiToHtml(text) : '';
  }, [parsed]);

  return (
    <div className="text-xs font-mono py-0.5 pl-1 overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-1.5 text-left text-faint cursor-pointer"
      >
        <span>↳</span>
        <span>ReadTaskOutput</span>
        {taskIdLabel && <span className="truncate text-faint">{taskIdLabel}</span>}
        {isRunning && <Spinner size="xs" />}
      </button>
      {expanded && hasToolInput(block.input) && (
        <div className="mt-1 pl-3">
          <div className="text-faint font-medium mb-0.5">Input</div>
          <pre className="text-faint whitespace-pre-wrap overflow-auto max-h-48">
            {formatToolInput(block.input)}
          </pre>
        </div>
      )}
      {expanded && logsHtml && (
        <div className="mt-1 pl-3">
          {hasToolInput(block.input) && <div className="text-faint font-medium mb-0.5">Result</div>}
          <pre
            className="ansi-log py-2 pr-2 rounded-md whitespace-pre-wrap overflow-auto max-h-48"
            dangerouslySetInnerHTML={{ __html: logsHtml }}
          />
        </div>
      )}
      {expanded && !logsHtml && parsed && (
        <div className="mt-1 pl-3">
          {hasToolInput(block.input) && <div className="text-faint font-medium mb-0.5">Result</div>}
          <pre className="text-faint whitespace-pre-wrap overflow-auto max-h-48">
            {typeof block.result === 'string' ? block.result : JSON.stringify(parsed, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

// ─── BaguetteMcpToolBlock ─────────────────────────────────────────────────────
// Tool-name dispatch for Baguette MCP tool calls. Shared by the typed renderer
// (`chat/ToolCallBlock`) and live-stream `chat/ToolUseBlock` (claude/cursor):
// callers pass plain data (`tool`, `args`, `result`, `isError`) rather than a
// specific message shape.

export default function BaguetteMcpToolBlock({
  tool: toolShortName,
  args: rawArgs = {},
  result,
  isError = false,
  startedAt,
  sessionId,
  agentId,
  userReplied = false,
  agents,
  onSelectAgent,
  tasks,
  onSelectTask,
}: {
  tool: string;
  args?: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  startedAt?: string | null;
  sessionId?: number | string | null;
  agentId?: number | null;
  userReplied?: boolean;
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
}) {
  const args = flattenMcpToolArgs(rawArgs);
  const mcpResult = parseMcpJsonResult(result);

  // AskUserQuestions routes through the Cursor `mcp` meta-tool (tool name in
  // args.tool) and historically was kind: 'mcp'; render the question card for
  // both shapes instead of a quiet MCP row.
  if (toolShortName === 'AskUserQuestion' || toolShortName === 'AskUserQuestions') {
    return (
      <AskUserQuestionBlock
        questions={args.questions}
        sessionId={sessionId != null ? Number(sessionId) : null}
        agentId={agentId}
        userReplied={userReplied}
      />
    );
  }

  if (
    toolShortName === 'CreateTodo' ||
    toolShortName === 'UpdateTodo' ||
    toolShortName === 'DeleteTodo'
  ) {
    return (
      <SessionTodoToolBlock
        toolName={toolShortName}
        args={args}
        mcpResult={mcpResult}
        result={result}
        isError={isError}
      />
    );
  }

  if (toolShortName === 'CreatePlan' || toolShortName === 'EditPlan') {
    const markdownFromResult = (mcpResult?.markdown as string | undefined) ?? '';
    const markdownFromArgs =
      typeof args.markdown === 'string' && args.markdown.trim() ? args.markdown : '';
    const markdown = markdownFromResult || (toolShortName === 'CreatePlan' ? markdownFromArgs : '');
    const interactive = args.interactive !== false;
    const heading = toolShortName === 'CreatePlan' ? 'Plan created' : 'Plan updated';
    const planFailed = mcpResult?.ok === false;
    const planErrorMessage =
      planFailed && typeof mcpResult?.error === 'string' ? mcpResult.error : null;
    return (
      <ShowPlanBlock
        heading={heading}
        markdown={markdown}
        isRunning={result == null}
        isError={isError || planFailed}
        errorMessage={planErrorMessage}
        sessionId={sessionId != null ? Number(sessionId) : null}
        agentId={agentId}
        interactive={interactive}
      />
    );
  }

  if (toolShortName === 'CreateIssue') {
    return <CreateIssueBlock block={{ result, isError, input: args }} />;
  }

  if (toolShortName === 'ConfigureMcpServer') {
    return <ConfigureMcpServerBlock args={args} result={result} isError={isError} />;
  }

  if (toolShortName === 'RequestMcpServer') {
    return (
      <RequestMcpServerToolBlock
        args={args}
        result={result}
        isError={isError}
        sessionId={sessionId}
      />
    );
  }

  if (toolShortName === 'GitPush') {
    return <GitPushToolBlock args={args} result={result} isError={isError} sessionId={sessionId} />;
  }

  if (toolShortName === 'CreateSession') {
    return (
      <CreateSessionToolBlock args={args} result={result} isError={isError} sessionId={sessionId} />
    );
  }

  if (
    (toolShortName === 'CreateSessionMessage' || toolShortName === 'CreateAgentMessage') &&
    (mcpResult?.approval_requested != null || mcpResult?.approval_outcome != null)
  ) {
    return (
      <McpSessionActionApprovalBlock
        toolName={toolShortName}
        args={args}
        result={result}
        isError={isError}
        sessionId={sessionId}
      />
    );
  }

  if (toolShortName === 'CreateAgentMessage') {
    return (
      <CreateAgentMessageBlock
        args={args}
        result={result}
        isError={isError}
        sessionId={sessionId}
      />
    );
  }

  if (toolShortName === 'PrUpsert') {
    return (
      <PrUpsertBlock
        title={(args.title as string | undefined) ?? '(no title)'}
        body={(args.description as string | undefined) ?? ''}
        result={result}
        isError={isError}
      />
    );
  }

  if (toolShortName === 'RunTask' || toolShortName === 'AwaitDetachedTask') {
    return (
      <TaskMcpToolBlock
        toolName={toolShortName}
        args={args}
        result={result}
        parsedResult={mcpResult}
        isError={isError}
        startedAt={startedAt}
        tasks={tasks}
        onSelectTask={onSelectTask}
      />
    );
  }

  if (
    toolShortName === 'StartSubagent' ||
    toolShortName === 'AwaitAgent' ||
    toolShortName === 'AwaitSubagent'
  ) {
    return (
      <SubagentMcpToolBlock
        toolName={toolShortName}
        args={args}
        result={result}
        parsedResult={mcpResult}
        isError={isError}
        startedAt={startedAt}
        parentAgentId={agentId}
        agents={agents}
        onSelectAgent={onSelectAgent}
      />
    );
  }

  if (toolShortName === 'PrComment') {
    const body = (args.body as string | undefined) ?? '';
    const path = args.path;
    const line = args.line;
    const preview = body.length > 60 ? body.slice(0, 57) + '…' : body;
    const detail = path && line ? `${path}:${line} — ${preview}` : preview;
    return (
      <QuietToolBlock
        icon="⚙"
        label={path && line ? 'PrComment (inline)' : 'PrComment'}
        detail={detail}
        isError={isError}
        result={result}
        input={args}
      />
    );
  }

  if (toolShortName === 'EditPrComment') {
    const body = (args.body as string | undefined) ?? '';
    return (
      <QuietToolBlock
        icon="⚙"
        label="EditPrComment"
        detail={body.length > 60 ? body.slice(0, 57) + '…' : body}
        isError={isError}
        result={result}
        input={args}
      />
    );
  }

  if (toolShortName === 'PrReview') {
    const commentCount = (args.comments as unknown[] | undefined)?.length ?? 0;
    const detail = [
      (args.body as string | undefined)?.slice(0, 60),
      commentCount > 0 ? `${commentCount} inline comment${commentCount > 1 ? 's' : ''}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <QuietToolBlock
        icon="⚙"
        label={`PrReview:${args.event ?? ''}`}
        detail={detail}
        isError={isError}
        result={result}
        input={args}
      />
    );
  }

  if (toolShortName === 'ReadTaskOutput') {
    return <ReadTaskOutputBlock block={{ result, input: args }} />;
  }

  if (toolShortName === 'UploadImage') {
    return <UploadImageBlock block={{ result, isError, input: args }} mcpResult={mcpResult} />;
  }

  if (toolShortName === 'SaveSessionFile') {
    const savedFile = mcpResult?.file as
      | {
          id?: number;
          filename?: string;
          size_bytes?: number;
          description?: string | null;
          download_url?: string;
        }
      | undefined;
    const filename =
      savedFile?.filename ??
      (args.filename as string | undefined) ??
      (args.file_path as string | undefined);
    return (
      <>
        <QuietToolBlock
          label="SaveSessionFile"
          detail={filename}
          isError={isError}
          result={result}
          input={args}
        />
        {savedFile?.download_url && savedFile?.filename ? (
          <div className="mt-1 ml-3 inline-flex items-center gap-3 rounded-md border border-strong bg-inset/40 px-3 py-2 text-xs">
            <FileIcon className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono font-medium text-heading truncate max-w-xs">
                  {savedFile.filename}
                </span>
                {savedFile.size_bytes != null && (
                  <span className="text-[11px] tabular-nums text-faint">
                    {formatSessionFileSize(savedFile.size_bytes)}
                  </span>
                )}
              </div>
              {savedFile.description ? (
                <p className="text-[11px] text-fg-muted truncate max-w-xs">
                  {savedFile.description}
                </p>
              ) : null}
            </div>
            <a
              href={savedFile.download_url}
              download={savedFile.filename}
              className="inline-flex items-center gap-1 rounded border border-strong bg-control px-2 py-1 text-[11px] font-medium text-secondary hover:bg-control-hover hover:text-heading transition-colors shrink-0"
            >
              <Download className="h-3 w-3" aria-hidden />
              Download
            </a>
          </div>
        ) : null}
      </>
    );
  }

  // Default quiet block: GitPush, GitPull, GitFetch, GetGithubPr, PrComments, etc.
  let detail: string | undefined;
  if (toolShortName === 'GitFetch') detail = args.branch as string | undefined;
  else if (toolShortName === 'PrWorkflowLogs') detail = `run ${args.runId ?? ''}`;
  else detail = mcpResult?.message as string | undefined;
  return (
    <QuietToolBlock
      icon="⚙"
      label={toolShortName}
      detail={detail}
      isError={isError}
      result={result}
      input={args}
    />
  );
}
