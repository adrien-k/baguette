import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';

/** Antigravity MCP clients abort held tool calls at 3m unless progress resets the deadline. */
export const ACP_MCP_PROGRESS_KEEPALIVE_MS = 15_000;

export type McpBridgeToolHandlerExtra = Pick<
  RequestHandlerExtra<ServerRequest, ServerNotification>,
  'signal' | 'sendNotification' | '_meta'
>;

export async function withAcpMcpProgressKeepalive<T>(
  extra: McpBridgeToolHandlerExtra | undefined,
  run: () => Promise<T> | T
): Promise<T> {
  const progressToken = extra?._meta?.progressToken;
  if (progressToken == null || typeof extra?.sendNotification !== 'function' || !extra?.signal) {
    return Promise.resolve(run());
  }

  let progress = 0;
  let keepalive: ReturnType<typeof setInterval> | undefined;

  const stopKeepalive = () => {
    if (keepalive != null) {
      clearInterval(keepalive);
      keepalive = undefined;
    }
  };

  const sendProgress = () => {
    if (extra.signal.aborted) {
      stopKeepalive();
      return;
    }
    void extra
      .sendNotification({
        method: 'notifications/progress',
        params: {
          progressToken,
          progress: progress++,
          message: 'Waiting for Baguette tool',
        },
      } as ServerNotification)
      .catch(() => {});
  };

  sendProgress();
  keepalive = setInterval(sendProgress, ACP_MCP_PROGRESS_KEEPALIVE_MS);
  if (typeof keepalive.unref === 'function') keepalive.unref();
  extra.signal.addEventListener('abort', stopKeepalive, { once: true });

  try {
    return await Promise.resolve(run());
  } finally {
    extra.signal.removeEventListener('abort', stopKeepalive);
    stopKeepalive();
  }
}
