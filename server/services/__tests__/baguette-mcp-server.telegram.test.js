/**
 * Tests for the TelegramSendMessage tool exposed through the baguette MCP server.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  const tool = (name, description, inputSchema, handler) => ({
    name,
    description,
    inputSchema,
    handler,
  });
  const createSdkMcpServer = vi.fn((opts) => ({ name: opts.name, tools: opts.tools }));
  return { tool, createSdkMcpServer };
});

vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd, _args, _opts, cb) => cb(null, { stdout: '', stderr: '' })),
}));

vi.mock('../github.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getOpenPR: vi.fn().mockResolvedValue(null) };
});

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, loadBaguetteConfig: vi.fn().mockResolvedValue(null) };
});

vi.mock('../agent-settings.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getGithubToken: vi.fn(() => 'ghtoken'),
  };
});

vi.mock('../logger.js', () => ({ default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, PUBLIC_HOST: 'https://baguette.test' };
});

vi.mock('../../prompts/loadPrompt.js', () => ({
  default: vi.fn().mockResolvedValue('prompt text'),
}));

vi.mock('../port-utils.js', () => ({ isPortListening: vi.fn().mockResolvedValue(false) }));

vi.mock('../telegram.js', () => ({
  sendMessage: vi.fn(),
}));

import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { sendMessage } from '../telegram.js';
import { buildBaguetteToolList } from '../mcp/server.js';
import { loadConfiguredTelegramIntegrations } from '../mcp/lib/telegram.js';
import { claudeAgentSdkPlugin } from '../../agent-sdks/claude/index.js';
import { BAGUETTE_MCP_TOOL_NAMES } from '../../../shared/baguette-mcp-tool-names.js';

// ─── Harness ────────────────────────────────────────────────────────────────

const REPO_SESSION = {
  id: 1,
  short_id: 'abc123',
  user_id: 7,
  is_global: 0,
  repo_id: 3,
  repo_full_name: 'owner/repo',
  base_branch: 'main',
  session_path: '/tmp/wt',
  agent_sdk: 'claude',
  model: 'claude-opus-5',
  auto_push: 1,
  integration_id: null,
  integration_context_json: null,
};

const GLOBAL_SESSION = {
  ...REPO_SESSION,
  id: 2,
  short_id: 'glb456',
  is_global: 1,
  repo_id: null,
  repo_full_name: '',
  base_branch: '',
};

const PERSONAL_BOT = {
  id: 10,
  type: 'telegram',
  name: 'Personal Bot',
  enabled: true,
  token: '123456:ABC-personal',
  config: {
    bot_username: 'personal_bot',
    api_base_url: null,
  },
};

const OPS_BOT = {
  id: 11,
  type: 'telegram',
  name: 'Ops Bot',
  enabled: true,
  token: '654321:XYZ-ops',
  config: {
    bot_username: 'ops_bot',
    api_base_url: 'http://127.0.0.1:9999',
  },
};

function makeEmptyUsageQuery(usageRows = []) {
  const chain = {
    where: () => chain,
    select: () => chain,
    sum: () => chain,
    groupBy: () => chain,
    groupByRaw: () => chain,
    orderBy: () => chain,
    then(onFulfilled, onRejected) {
      return Promise.resolve(usageRows).then(onFulfilled, onRejected);
    },
  };
  return chain;
}

async function buildTools({
  session = REPO_SESSION,
  integrations = [PERSONAL_BOT],
  usageRows = [],
  defaultChatId = '999000',
} = {}) {
  const sessionCopy = { ...session };
  const integrationsRef = { current: integrations };
  const patchSession = vi.fn(async (_id, data) => {
    if (data?.integration_context_json != null) {
      sessionCopy.integration_context_json = data.integration_context_json;
    }
    return { ...sessionCopy };
  });

  const db = (table) => {
    if (table === 'sessions') return { where: () => ({ first: async () => ({ ...sessionCopy }) }) };
    if (table === 'usage') return makeEmptyUsageQuery(usageRows);
    return { where: () => ({ first: async () => null }) };
  };

  const findIntegrations = vi.fn(async () => ({ data: integrationsRef.current }));
  const app = {
    get: (key) => (key === 'db' ? db : null),
    service: (name) => {
      if (name === 'integrations') return { find: findIntegrations };
      if (name === 'user-telegram-settings') {
        return {
          getForUser: async () =>
            defaultChatId != null
              ? { user_id: sessionCopy.user_id, default_chat_id: defaultChatId }
              : null,
        };
      }
      if (name === 'sessions') return { patch: patchSession };
      if (name === 'admin/slack') return { find: async () => [] };
      return {
        patch: vi.fn(),
        get: async () => ({ id: sessionCopy.user_id, access_token: 'tok' }),
      };
    },
  };

  const telegramIntegrations = await loadConfiguredTelegramIntegrations(app);
  claudeAgentSdkPlugin.adaptTools(
    await buildBaguetteToolList(sessionCopy, app, { telegramIntegrations })
  );
  return {
    tools: createSdkMcpServer.mock.calls.at(-1)[0].tools,
    integrationsRef,
    findIntegrations,
    patchSession,
    sessionCopy,
  };
}

const call = (tools, name, args = {}) => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`Tool '${name}' not found`);
  return tool.handler(args, null);
};

const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => {
  vi.clearAllMocks();
  sendMessage.mockResolvedValue({
    message_id: 501,
    message_ids: [501],
    chat_id: '999000',
  });
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('tool registration', () => {
  it('registers TelegramSendMessage in BAGUETTE_MCP_TOOL_NAMES', () => {
    expect(BAGUETTE_MCP_TOOL_NAMES.has('TelegramSendMessage')).toBe(true);
    expect(BAGUETTE_MCP_TOOL_NAMES.has('SetTelegramOutboundSendMode')).toBe(true);
  });

  it('omits TelegramSendMessage when user has no enabled Telegram integrations', async () => {
    const { tools } = await buildTools({ integrations: [] });
    expect(tools.map((t) => t.name)).not.toContain('TelegramSendMessage');
  });

  it('omits TelegramSendMessage when integrations are disabled or lack a token', async () => {
    const { tools } = await buildTools({
      integrations: [
        { ...PERSONAL_BOT, enabled: false },
        { ...OPS_BOT, token: null },
      ],
    });
    expect(tools.map((t) => t.name)).not.toContain('TelegramSendMessage');
  });

  it('exposes TelegramSendMessage in repo sessions when enabled', async () => {
    const { tools } = await buildTools({ session: REPO_SESSION, integrations: [PERSONAL_BOT] });
    expect(tools.map((t) => t.name)).toContain('TelegramSendMessage');
  });

  it('exposes TelegramSendMessage in non-integration global sessions when enabled', async () => {
    const { tools } = await buildTools({ session: GLOBAL_SESSION, integrations: [PERSONAL_BOT] });
    expect(tools.map((t) => t.name)).toContain('TelegramSendMessage');
  });

  it('omits TelegramSendMessage in Telegram-originated global sessions by default', async () => {
    const telegramGlobalSession = {
      ...GLOBAL_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242' }),
    };
    const { tools } = await buildTools({
      session: telegramGlobalSession,
      integrations: [PERSONAL_BOT],
    });
    expect(tools.map((t) => t.name)).not.toContain('TelegramSendMessage');
    expect(tools.map((t) => t.name)).toContain('SetTelegramOutboundSendMode');
  });

  it('exposes TelegramSendMessage in Telegram-originated sessions when this conversation is mcp send', async () => {
    const telegramGlobalSession = {
      ...GLOBAL_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({
        chat_id: '4242',
        outbound_send_mode: 'mcp',
      }),
    };
    const { tools } = await buildTools({
      session: telegramGlobalSession,
      integrations: [PERSONAL_BOT],
    });
    expect(tools.map((t) => t.name)).toContain('TelegramSendMessage');
    expect(tools.map((t) => t.name)).toContain('SetTelegramOutboundSendMode');
  });

  it('does not treat a Slack-spawned global child as a Telegram conversation', async () => {
    const slackChild = {
      ...GLOBAL_SESSION,
      integration_id: 99,
      integration_context_json: null,
    };
    const { tools } = await buildTools({ session: slackChild, integrations: [PERSONAL_BOT] });
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('SetTelegramOutboundSendMode');
    expect(names).toContain('TelegramSendMessage');
  });

  it('does not expose SetTelegramOutboundSendMode on repo sessions', async () => {
    const { tools } = await buildTools({ session: REPO_SESSION, integrations: [PERSONAL_BOT] });
    expect(tools.map((t) => t.name)).not.toContain('SetTelegramOutboundSendMode');
  });

  it('SetTelegramOutboundSendMode stores mcp on the Telegram session context', async () => {
    const telegramGlobalSession = {
      ...GLOBAL_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242' }),
    };
    const { tools, patchSession, sessionCopy } = await buildTools({
      session: telegramGlobalSession,
      integrations: [PERSONAL_BOT],
    });
    const result = parse(await call(tools, 'SetTelegramOutboundSendMode', { mode: 'mcp' }));
    expect(result).toMatchObject({ ok: true, outbound_send_mode: 'mcp' });
    expect(JSON.parse(sessionCopy.integration_context_json).outbound_send_mode).toBe('mcp');
    expect(patchSession).toHaveBeenCalled();
  });
});

describe('TelegramSendMessage — integration selection', () => {
  it('auto-selects the sole configured integration', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    const result = parse(await call(tools, 'TelegramSendMessage', { text: 'Deploy done' }));

    expect(result).toMatchObject({
      ok: true,
      message_id: 501,
      chat_id: '999000',
      integration: 'Personal Bot',
      integration_id: 10,
    });
    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({ chatId: '999000' })
    );
  });

  it('matches explicit integration name (exact and case-insensitive)', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT, OPS_BOT] });

    const exact = parse(
      await call(tools, 'TelegramSendMessage', {
        text: 'Alert',
        chat_id: '555',
        integration: 'Ops Bot',
      })
    );
    expect(exact).toMatchObject({ ok: true, integration: 'Ops Bot', integration_id: 11 });
    expect(sendMessage).toHaveBeenLastCalledWith(
      '654321:XYZ-ops',
      expect.objectContaining({ chatId: '555', baseUrl: 'http://127.0.0.1:9999' })
    );

    const ci = parse(
      await call(tools, 'TelegramSendMessage', {
        text: 'Alert 2',
        chat_id: '555',
        integration: 'ops bot',
      })
    );
    expect(ci).toMatchObject({ ok: true, integration: 'Ops Bot', integration_id: 11 });
  });

  it('returns an error listing available integrations for an unknown name', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT, OPS_BOT] });
    const result = parse(
      await call(tools, 'TelegramSendMessage', { text: 'hi', integration: 'Missing Bot' })
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Personal Bot');
    expect(result.error).toContain('Ops Bot');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('selects the originating integration automatically when multiple integrations exist', async () => {
    const telegramSession = {
      ...REPO_SESSION,
      integration_id: OPS_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '7777', message_thread_id: 42 }),
    };
    sendMessage.mockResolvedValueOnce({ message_id: 801, message_ids: [801], chat_id: '7777' });

    const { tools } = await buildTools({
      session: telegramSession,
      integrations: [PERSONAL_BOT, OPS_BOT],
    });
    const result = parse(await call(tools, 'TelegramSendMessage', { text: 'Reply from ops' }));

    expect(result).toMatchObject({
      ok: true,
      message_id: 801,
      chat_id: '7777',
      integration: 'Ops Bot',
      integration_id: 11,
    });
    expect(sendMessage).toHaveBeenCalledWith(
      '654321:XYZ-ops',
      expect.objectContaining({
        chatId: '7777',
        messageThreadId: 42,
        text: 'Reply from ops',
      })
    );
  });

  it('returns an ambiguous error when multiple integrations exist and none is specified', async () => {
    const { tools } = await buildTools({
      session: REPO_SESSION,
      integrations: [PERSONAL_BOT, OPS_BOT],
    });
    const result = parse(
      await call(tools, 'TelegramSendMessage', { text: 'Ambiguous', chat_id: '555' })
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/multiple telegram integrations/i);
    expect(result.error).toContain('Personal Bot');
    expect(result.error).toContain('Ops Bot');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('fails gracefully if integrations were disabled mid-session', async () => {
    const { tools, integrationsRef } = await buildTools({ integrations: [PERSONAL_BOT] });
    integrationsRef.current = [];

    const result = parse(await call(tools, 'TelegramSendMessage', { text: 'Too late' }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not configured/i);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('TelegramSendMessage — chat_id & thread resolution', () => {
  it('uses explicit chat_id and trims whitespace', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    await call(tools, 'TelegramSendMessage', { text: 'Direct', chat_id: '  -10012345  ' });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({ chatId: '-10012345' })
    );
  });

  it('falls back to originating chat_id and message_thread_id in Telegram sessions', async () => {
    const telegramSession = {
      ...REPO_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242', message_thread_id: 19 }),
    };
    const { tools } = await buildTools({
      session: telegramSession,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'Threaded reply' });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({ chatId: '4242', messageThreadId: 19 })
    );
  });

  it('does not leak originating message_thread_id when sending to a different explicit chat_id', async () => {
    const telegramSession = {
      ...REPO_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242', message_thread_id: 19 }),
    };
    const { tools } = await buildTools({
      session: telegramSession,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'Other chat', chat_id: '8888' });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({ chatId: '8888', messageThreadId: undefined })
    );
  });

  it('falls back to integration default_chat_id when no explicit or originating chat_id exists', async () => {
    const { tools } = await buildTools({
      session: REPO_SESSION,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'Default chat msg' });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({ chatId: '999000' })
    );
  });

  it('returns a helpful error when no chat_id can be resolved', async () => {
    const { tools } = await buildTools({
      session: REPO_SESSION,
      integrations: [OPS_BOT],
      defaultChatId: null,
    });
    const result = parse(await call(tools, 'TelegramSendMessage', { text: 'Nowhere to send' }));

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Provide chat_id/i);
    expect(result.error).toMatch(/Default chat ID/i);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('TelegramSendMessage — formatting, options & error handling', () => {
  it('appends a concise Baguette session footer for non-Telegram repo sessions', async () => {
    const { tools } = await buildTools({
      session: REPO_SESSION,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'PR is ready' });

    const { text } = sendMessage.mock.calls[0][1];
    expect(text).toContain('PR is ready');
    expect(text).toContain('baguette#1');
    expect(text).toContain('Claude claude-opus-5');
    expect(text).toContain('https://baguette.test/sessions/1');
  });

  it('omits the footer when replying to the originating Telegram chat', async () => {
    const telegramSession = {
      ...REPO_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242' }),
    };
    const { tools } = await buildTools({
      session: telegramSession,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'Clean reply without footer' });

    const { text } = sendMessage.mock.calls[0][1];
    expect(text).toBe('Clean reply without footer');
  });

  it('appends a footer with integration URL when a Telegram session posts to a different chat', async () => {
    const telegramSession = {
      ...REPO_SESSION,
      integration_id: PERSONAL_BOT.id,
      integration_context_json: JSON.stringify({ chat_id: '4242' }),
    };
    const { tools } = await buildTools({
      session: telegramSession,
      integrations: [PERSONAL_BOT],
    });
    await call(tools, 'TelegramSendMessage', { text: 'Cross-chat update', chat_id: '9999' });

    const { text } = sendMessage.mock.calls[0][1];
    expect(text).toContain('Cross-chat update');
    expect(text).toContain('baguette#1');
    expect(text).toContain('https://baguette.test/integrations/10/sessions/1');
  });

  it('passes silent and message_thread_id flags through to sendMessage', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    await call(tools, 'TelegramSendMessage', {
      text: 'Quiet update',
      chat_id: '999000',
      message_thread_id: 77,
      silent: true,
    });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({
        chatId: '999000',
        messageThreadId: 77,
        disableNotification: true,
      })
    );
  });

  it('passes parse_mode: "HTML" through to sendMessage with sanitized HTML', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    await call(tools, 'TelegramSendMessage', {
      text: '<b>Bold title</b> & status update <unknown>',
      chat_id: '999000',
      parse_mode: 'html',
    });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({
        chatId: '999000',
        parseMode: 'HTML',
        text: expect.stringContaining('<b>Bold title</b> &amp; status update &lt;unknown&gt;'),
      })
    );
  });

  it('defaults parse_mode to undefined when omitted', async () => {
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    await call(tools, 'TelegramSendMessage', {
      text: 'Plain message',
      chat_id: '999000',
    });

    expect(sendMessage).toHaveBeenCalledWith(
      '123456:ABC-personal',
      expect.objectContaining({
        chatId: '999000',
        parseMode: undefined,
        text: expect.stringContaining('Plain message'),
      })
    );
  });

  it('reports Telegram API errors via fail() instead of throwing', async () => {
    sendMessage.mockRejectedValueOnce(new Error('Telegram sendMessage failed: 403 Forbidden'));
    const { tools } = await buildTools({ integrations: [PERSONAL_BOT] });
    const result = parse(await call(tools, 'TelegramSendMessage', { text: 'Blocked' }));

    expect(result).toMatchObject({ ok: false });
    expect(result.error).toMatch(/403 Forbidden/);
  });
});
