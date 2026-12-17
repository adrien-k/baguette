import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AuthenticateResponse,
  type ClientConnection,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeResponse,
  type McpServer as AcpMcpServer,
  type NewSessionResponse,
  type PermissionOption,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionResponse,
  type ResumeSessionResponse,
  type SendRequestOptions,
  type SessionNotification,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';

const DEFAULT_ACP_ARGS = ['acp', '--dangerously-skip-permissions', '--disable-telemetry'];
const COORDINATION_ACP_ARGS = ['acp', '--disable-telemetry'];
const FILESYSTEM_WRITE_OR_SHELL_KINDS = new Set(['edit', 'delete', 'move', 'execute']);
const ALLOWED_GLOBAL_TOOL_KINDS = new Set(['read', 'search', 'think', 'fetch', 'switch_mode']);
const STDERR_TAIL_LIMIT = 4096;

export type AcpModelInfo = {
  modelId: string;
  name?: string;
  description?: string | null;
};

export type AcpSessionWithModels = (NewSessionResponse | ResumeSessionResponse) & {
  sessionId?: string;
  models?: {
    availableModels?: AcpModelInfo[];
    currentModelId?: string;
  };
};

export type AcpSpawnOptions = {
  binary: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  spawnImpl?: typeof spawn;
  systemPromptMetaKey?: string;
  /** When false, write/edit/shell tools are denied (read-only + web fetch remain allowed) and permissions are not skipped. */
  filesystemAccess?: boolean;
  /**
   * Advertise URL elicitation support in `initialize` (`clientCapabilities.elicitation.url`)
   * and answer the agent's `elicitation/create` requests through `onElicitation`.
   * Required for flows like Codex ChatGPT device-code login.
   */
  urlElicitation?: boolean;
  /**
   * Answer an `elicitation/create` request. `accept` tells the agent to continue
   * (e.g. keep polling a device-code login); `decline`/`cancel` abort it.
   */
  onElicitation?: (
    params: CreateElicitationRequest,
    signal: AbortSignal
  ) => Promise<CreateElicitationResponse> | CreateElicitationResponse;
};

type AcpPermissionToolCall = {
  toolCallId?: string;
  kind?: string;
  title?: string;
  name?: string;
  rawInput?: unknown;
};

function isMcpToolPermissionCall(toolCall: AcpPermissionToolCall | null | undefined): boolean {
  if (!toolCall) return false;
  for (const field of [toolCall.name, toolCall.title, toolCall.toolCallId]) {
    if (typeof field !== 'string') continue;
    const trimmed = field.trim();
    if (/^(call_mcp_tool|mcp__|mcp_)/i.test(trimmed)) return true;
  }
  const input = toolCall.rawInput;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    if (typeof rec.ServerName === 'string' && typeof rec.ToolName === 'string') return true;
  }
  return false;
}

export function acpProcessArgs({
  filesystemAccess = true,
  args,
}: {
  filesystemAccess?: boolean;
  args?: string[];
}): string[] {
  if (args) return args;
  if (filesystemAccess) return DEFAULT_ACP_ARGS;
  return COORDINATION_ACP_ARGS;
}

/** True when a global (read-only + fetch) session should reject this permission request. */
export function acpPermissionDeniesFilesystem(
  toolCall: AcpPermissionToolCall | null | undefined,
  filesystemAccess: boolean
): boolean {
  if (filesystemAccess) return false;
  // Antigravity ACP tags `call_mcp_tool` permission requests with `kind: 'execute'`,
  // so allow MCP calls before checking filesystem/shell kinds.
  if (isMcpToolPermissionCall(toolCall)) return false;
  const kind = typeof toolCall?.kind === 'string' ? toolCall.kind : '';
  if (FILESYSTEM_WRITE_OR_SHELL_KINDS.has(kind)) return true;
  if (ALLOWED_GLOBAL_TOOL_KINDS.has(kind)) return false;
  const label = [toolCall?.title, toolCall?.name]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ');
  if (!label) return true;
  return /\b(shell|bash|write|edit|delete|rm|mv|cp|mkdir|touch|sed)\b/i.test(label);
}

export interface AcpClientLike {
  readonly stderrTail: string;
  onSessionUpdate(listener: (notification: SessionNotification) => void): () => void;
  initialize(): Promise<InitializeResponse>;
  authenticate(
    methodId: string,
    options?: SendRequestOptions
  ): Promise<AuthenticateResponse | void>;
  newSession(params: {
    cwd: string;
    mcpServers?: AcpMcpServer[];
    systemPromptAppend?: string | null;
  }): Promise<AcpSessionWithModels>;
  resumeSession(params: {
    sessionId: string;
    cwd: string;
    mcpServers?: AcpMcpServer[];
    systemPromptAppend?: string | null;
  }): Promise<AcpSessionWithModels>;
  setModel(sessionId: string, modelId: string): Promise<unknown>;
  setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<SetSessionConfigOptionResponse>;
  prompt(
    params: Pick<PromptRequest, 'sessionId' | 'prompt'>,
    options?: SendRequestOptions
  ): Promise<PromptResponse>;
  cancel(sessionId: string): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  close(): Promise<void>;
}

export function selectAcpPermissionOption(
  options: PermissionOption[],
  { denyFilesystem = false }: { denyFilesystem?: boolean } = {}
): PermissionOption | null {
  if (!options.length) return null;
  if (denyFilesystem) {
    return (
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always') ??
      null
    );
  }
  return (
    options.find((o) => o.kind === 'allow_always') ??
    options.find((o) => o.kind === 'allow_once') ??
    options[0] ??
    null
  );
}

function nestedValue(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** True when initialize advertised client-provided `systemPrompt` (ACP v1 or v2). */
export function agentAdvertisesClientSystemPrompt(init: unknown): boolean {
  const v2 = nestedValue(init, ['capabilities', 'session', 'systemPrompt']);
  if (v2 != null) return true;
  const v1 = nestedValue(init, ['agentCapabilities', 'sessionCapabilities', 'systemPrompt']);
  return v1 != null;
}

function trimmedSystemPromptAppend(
  systemPromptAppend: string | null | undefined
): string | undefined {
  const trimmed = typeof systemPromptAppend === 'string' ? systemPromptAppend.trim() : '';
  return trimmed || undefined;
}

/**
 * First-class ACP `systemPrompt` (append mode). Codex ACP reads this on
 * `session/new` / `session/resume`; `_meta.*.systemPrompt` is ignored.
 */
export function buildAcpClientSystemPrompt(
  systemPromptAppend: string | null | undefined
): { mode: 'append'; content: Array<{ type: 'text'; text: string }> } | undefined {
  const trimmed = trimmedSystemPromptAppend(systemPromptAppend);
  if (!trimmed) return undefined;
  return {
    mode: 'append',
    content: [{ type: 'text', text: trimmed }],
  };
}

export function buildSystemPromptMeta(
  systemPromptAppend: string | null | undefined,
  metaKey = 'antigravity'
): Record<string, unknown> | undefined {
  const trimmed = trimmedSystemPromptAppend(systemPromptAppend);
  if (!trimmed) return undefined;
  return {
    [metaKey]: {
      systemPrompt: {
        append: trimmed,
      },
    },
  };
}

/**
 * Generic stdio ACP client wrapping a spawned ACP subprocess via `@agentclientprotocol/sdk`.
 */
export class AcpProcessClient implements AcpClientLike {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly connection: ClientConnection;
  private readonly sessionUpdateListeners = new Set<(notification: SessionNotification) => void>();
  private readonly systemPromptMetaKey: string;
  private readonly filesystemAccess: boolean;
  private readonly urlElicitation: boolean;
  private readonly onElicitation: AcpSpawnOptions['onElicitation'] | null;
  private stderrBuffer = '';
  private exited = false;
  private spawnError: Error | null = null;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private supportsClientSystemPrompt = false;

  private constructor(
    child: ChildProcessWithoutNullStreams,
    systemPromptMetaKey = 'antigravity',
    filesystemAccess = true,
    urlElicitation = false,
    onElicitation: AcpSpawnOptions['onElicitation'] | null = null
  ) {
    this.child = child;
    this.systemPromptMetaKey = systemPromptMetaKey;
    this.filesystemAccess = filesystemAccess;
    this.urlElicitation = urlElicitation;
    this.onElicitation = onElicitation;

    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      this.stderrBuffer = (this.stderrBuffer + text).slice(-STDERR_TAIL_LIMIT);
    });

    child.once('error', (err: Error) => {
      this.spawnError = err;
      this.exited = true;
      this.connection.close(err);
    });

    child.once('exit', (code, signal) => {
      this.exited = true;
      if (!this.closed && code !== 0) {
        const detail = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
        const tail = this.stderrTail.trim();
        const suffix = tail ? `: ${tail}` : '';
        this.connection.close(new Error(`ACP process exited (${detail})${suffix}`));
      }
    });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
    );

    const app = client({ name: 'baguette' })
      .onNotification(methods.client.session.update, ({ params }) => {
        for (const listener of this.sessionUpdateListeners) {
          listener(params);
        }
      })
      .onRequest(
        methods.client.session.requestPermission,
        ({ params, signal }): RequestPermissionResponse => {
          if (this.closed || signal.aborted) {
            return { outcome: { outcome: 'cancelled' } };
          }
          const toolCall = (params as { toolCall?: AcpPermissionToolCall }).toolCall;
          const denyFilesystem = acpPermissionDeniesFilesystem(toolCall, this.filesystemAccess);
          const option = selectAcpPermissionOption(params.options ?? [], { denyFilesystem });
          if (!option) {
            return { outcome: { outcome: 'cancelled' } };
          }
          return {
            outcome: {
              outcome: 'selected',
              optionId: option.optionId,
            },
          };
        }
      );

    if (this.onElicitation) {
      app.onRequest(
        methods.client.elicitation.create,
        async ({ params, signal }): Promise<CreateElicitationResponse> => {
          if (this.closed || signal.aborted) {
            return { action: 'cancel' };
          }
          return await this.onElicitation!(params as CreateElicitationRequest, signal);
        }
      );
    }

    this.connection = app.connect(stream);
  }

  static spawn(options: AcpSpawnOptions): AcpProcessClient {
    const spawnFn = options.spawnImpl ?? spawn;
    const filesystemAccess = options.filesystemAccess !== false;
    const args = acpProcessArgs({ filesystemAccess, args: options.args });
    const child = spawnFn(options.binary, args, {
      cwd: options.cwd || process.cwd(),
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;
    return new AcpProcessClient(
      child,
      options.systemPromptMetaKey,
      filesystemAccess,
      options.urlElicitation === true,
      options.onElicitation ?? null
    );
  }

  get stderrTail(): string {
    return this.stderrBuffer;
  }

  onSessionUpdate(listener: (notification: SessionNotification) => void): () => void {
    this.sessionUpdateListeners.add(listener);
    return () => {
      this.sessionUpdateListeners.delete(listener);
    };
  }

  private enrichError(err: unknown): Error {
    if (this.spawnError) return this.spawnError;
    if (err instanceof Error) {
      const tail = this.stderrTail.trim();
      if (tail && !err.message.includes(tail)) {
        const enriched = new Error(`${err.message} (${tail})`) as Error & {
          code?: unknown;
          data?: unknown;
        };
        const withCode = err as Error & { code?: unknown; data?: unknown };
        if (withCode.code !== undefined) enriched.code = withCode.code;
        if (withCode.data !== undefined) enriched.data = withCode.data;
        enriched.name = err.name;
        return enriched;
      }
      return err;
    }
    return new Error(String(err));
  }

  private async requestWithContext<T>(fn: () => Promise<T>): Promise<T> {
    if (this.spawnError) throw this.spawnError;
    try {
      return await fn();
    } catch (err) {
      throw this.enrichError(err);
    }
  }

  async initialize(): Promise<InitializeResponse> {
    const result = await this.requestWithContext(() =>
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'baguette', version: '1.0.0' },
        clientCapabilities: {
          ...(this.urlElicitation ? { elicitation: { url: {} } } : {}),
          // Advertise live `notice` session updates so agents (e.g. codex-acp)
          // send warnings as structured notices instead of leaking them into
          // the transcript as agent message chunks.
          session: { notices: {} },
        },
      })
    );
    this.supportsClientSystemPrompt = agentAdvertisesClientSystemPrompt(result);
    return result;
  }

  async authenticate(
    methodId: string,
    options?: SendRequestOptions
  ): Promise<AuthenticateResponse | void> {
    return this.requestWithContext(() =>
      this.connection.agent.request(methods.agent.authenticate, { methodId }, options)
    );
  }

  private sessionPromptFields(systemPromptAppend?: string | null): {
    systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
    _meta?: Record<string, unknown>;
  } {
    const _meta = buildSystemPromptMeta(systemPromptAppend, this.systemPromptMetaKey);
    const systemPrompt = this.supportsClientSystemPrompt
      ? buildAcpClientSystemPrompt(systemPromptAppend)
      : undefined;
    return {
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(_meta ? { _meta } : {}),
    };
  }

  async newSession({
    cwd,
    mcpServers = [],
    systemPromptAppend,
  }: {
    cwd: string;
    mcpServers?: AcpMcpServer[];
    systemPromptAppend?: string | null;
  }): Promise<AcpSessionWithModels> {
    const promptFields = this.sessionPromptFields(systemPromptAppend);
    return this.requestWithContext(() =>
      this.connection.agent.request(methods.agent.session.new, {
        cwd,
        mcpServers,
        ...promptFields,
      })
    ) as Promise<AcpSessionWithModels>;
  }

  async resumeSession({
    sessionId,
    cwd,
    mcpServers = [],
    systemPromptAppend,
  }: {
    sessionId: string;
    cwd: string;
    mcpServers?: AcpMcpServer[];
    systemPromptAppend?: string | null;
  }): Promise<AcpSessionWithModels> {
    const promptFields = this.sessionPromptFields(systemPromptAppend);
    return this.requestWithContext(() =>
      this.connection.agent.request(methods.agent.session.resume, {
        sessionId,
        cwd,
        mcpServers,
        ...promptFields,
      })
    ) as Promise<AcpSessionWithModels>;
  }

  async setModel(sessionId: string, modelId: string): Promise<unknown> {
    return this.requestWithContext(() =>
      this.connection.agent.request('session/set_model', { sessionId, modelId })
    );
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<SetSessionConfigOptionResponse> {
    return this.requestWithContext(() =>
      this.connection.agent.request(methods.agent.session.setConfigOption, {
        sessionId,
        configId,
        value,
      })
    );
  }

  async prompt(
    params: Pick<PromptRequest, 'sessionId' | 'prompt'>,
    options?: SendRequestOptions
  ): Promise<PromptResponse> {
    return this.requestWithContext(() =>
      this.connection.agent.request(
        methods.agent.session.prompt,
        {
          sessionId: params.sessionId,
          prompt: params.prompt,
        },
        options
      )
    );
  }

  async cancel(sessionId: string): Promise<void> {
    if (this.closed || this.exited) return;
    try {
      await this.connection.agent.notify(methods.agent.session.cancel, { sessionId });
    } catch {
      // Best-effort cancellation on shutdown.
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    if (this.closed || this.exited) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.connection.agent.request(methods.agent.session.close, { sessionId }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1500);
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } catch {
      // Best-effort close.
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      try {
        this.connection.close();
      } catch {
        // Ignore stream close errors.
      }
      try {
        this.child.stdin.end();
      } catch {
        // Ignore stdin close errors.
      }
      if (!this.exited && !this.child.killed) {
        try {
          this.child.kill('SIGTERM');
        } catch {
          // Ignore kill errors.
        }
        const killTimer = setTimeout(() => {
          if (!this.exited) {
            try {
              this.child.kill('SIGKILL');
            } catch {
              // Ignore SIGKILL errors.
            }
          }
        }, 2000);
        if (typeof killTimer.unref === 'function') killTimer.unref();

        await new Promise<void>((resolve) => {
          if (this.exited) {
            clearTimeout(killTimer);
            resolve();
            return;
          }
          const doneTimer = setTimeout(() => {
            this.child.off('exit', onExit);
            resolve();
          }, 500);
          if (typeof doneTimer.unref === 'function') doneTimer.unref();
          const onExit = () => {
            clearTimeout(doneTimer);
            clearTimeout(killTimer);
            resolve();
          };
          this.child.once('exit', onExit);
        });
      }
    })();
    return this.closePromise;
  }
}
