import { test, expect } from './fixtures.js';
import {
  MOCK_E2E_ASK_ANSWER_SUMMARY,
  MOCK_E2E_ASK_QUESTION_PROMPT,
  MOCK_E2E_ASK_QUESTION_TEXT,
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_QUICK_TURN_SUMMARY,
  MOCK_E2E_TELEGRAM_INBOUND_MCP_PROMPT,
  MOCK_E2E_TELEGRAM_INBOUND_REPLY,
  MOCK_E2E_TELEGRAM_OUTBOUND_TEXT,
  MOCK_E2E_TELEGRAM_SEND_PROMPT,
  MOCK_STANDARD_MODEL_ID,
} from '../shared/mock-agent-sdk.js';
import { escapeGithubHashRefs } from '../shared/agent-display-title.js';
import {
  createLocalRepo,
  devLogin,
  e2eNumericSessionId,
  localRepoName,
  openSessionViewTab,
  parseSessionIdFromUrl,
  ensureMockE2eConfigs,
  patchUserSessionDefaults,
  setupAccountModelDefaults,
  startMockBuilderSession,
} from './helpers.js';
import { startE2eMockTelegramServer } from './mock-telegram-server.js';

const WIDE_VIEWPORT = { width: 1280, height: 900 };
const INTEGRATION_NAME = 'Telegram Adrien';
const TEST_CHAT_ID = '777001';

function telegramSettingsSection(page) {
  return page.getByRole('main');
}

async function listIntegrations(page) {
  const res = await page.request.get('/api/integrations');
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return Array.isArray(body) ? body : (body.data ?? []);
}

async function listIntegrationSessions(page, integrationId) {
  const res = await page.request.get('/api/sessions', {
    params: { integration_id: integrationId, $limit: 50 },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return Array.isArray(body) ? body : (body.data ?? []);
}

async function expandIntegrationSessionGroup(page, integrationId) {
  const group = page.locator(
    `[data-testid="session-integration-group"][data-integration-id="${integrationId}"]`
  );
  await expect(group).toBeVisible({ timeout: 30_000 });
  const toggle = group.getByTestId('session-integration-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

async function listSessionMessages(page, sessionId) {
  const res = await page.request.get('/api/messages', {
    params: { session_id: sessionId, $limit: 200 },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return Array.isArray(body) ? body : (body.data ?? []);
}

async function waitForPrimaryBuilderCompleted(page, sessionId, timeout = 60_000) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get('/api/agents', {
          params: { session_id: sessionId, $limit: 20 },
        });
        if (!res.ok()) return null;
        const body = await res.json();
        const agents = Array.isArray(body) ? body : (body.data ?? []);
        const primary = agents.find((a) => a.is_primary);
        return primary?.status ?? null;
      },
      { timeout, intervals: [250, 500, 1000] }
    )
    .toBe('completed');
}

function parseMessageJson(row) {
  if (!row?.message_json) return null;
  if (typeof row.message_json === 'object') return row.message_json;
  try {
    return JSON.parse(row.message_json);
  } catch {
    return null;
  }
}

test.describe('Telegram integration e2e', () => {
  let mockTelegram;

  test.beforeAll(async () => {
    mockTelegram = await startE2eMockTelegramServer();
  });

  test.afterAll(async () => {
    await mockTelegram?.close();
  });

  test('full Telegram lifecycle: setup, test, outbound MCP, inbound Global session, repo restrictions, isolation, continuation, fallback, and commands', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);
    const { configA } = await ensureMockE2eConfigs(page);
    await setupAccountModelDefaults(page, configA);
    await patchUserSessionDefaults(page, {
      global_default_config_id: configA.id,
      global_default_model: { model: MOCK_STANDARD_MODEL_ID, model_params: null },
    });

    // 1. Create two local repos: one allowed, one blocked.
    const allowedRepoName = localRepoName();
    const allowedRepoId = await createLocalRepo(page, allowedRepoName);
    const blockedRepoName = localRepoName();
    const blockedRepoId = await createLocalRepo(page, blockedRepoName);

    // 2. Configure global Telegram bot via Admin → Telegram UI.
    await page.goto('/admin?tab=telegram');
    await expect(page.getByText('How to create & configure the bot')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('Threaded Mode').first()).toBeVisible();
    await expect(page.getByText('Sidebar mode').first()).toBeVisible();
    await expect(page.getByText('Disallow users to create new threads').first()).toBeVisible();
    await expect(page.getByText('/setcommands').first()).toBeVisible();
    await expect(page.getByTestId('botfather-commands-block')).toContainText(
      'archive - Archive session and close topic thread'
    );

    await page.getByRole('button', { name: 'Add Telegram bot' }).click();
    await page.getByLabel('Bot name').fill(INTEGRATION_NAME);
    await page.getByLabel('Bot token').fill(mockTelegram.token);
    await page.getByRole('button', { name: 'Add bot', exact: true }).click();

    // 3. Patch integration api_base_url to point at the local mock Telegram server and run Test.
    let integrationId;
    try {
      await expect
        .poll(
          async () => {
            const all = await listIntegrations(page);
            const match = all.find((item) => item.name === INTEGRATION_NAME);
            integrationId = match?.id;
            return integrationId ?? null;
          },
          { timeout: 30_000 }
        )
        .not.toBeNull();

      const patchResult = await page.evaluate(
        async ({ id, apiBaseUrl }) => {
          const res = await fetch(`/api/integrations/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ config: { api_base_url: apiBaseUrl } }),
          });
          return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
        },
        { id: integrationId, apiBaseUrl: mockTelegram.url }
      );
      expect(patchResult.ok).toBe(true);
      expect(patchResult.body?.config?.api_base_url).toBe(mockTelegram.url);

      const adminBotCard = page
        .locator('[data-testid="admin-telegram-bot-card"]')
        .filter({ hasText: INTEGRATION_NAME })
        .first();
      await expect(adminBotCard).toBeVisible({ timeout: 30_000 });
      await adminBotCard.getByRole('button', { name: 'Test', exact: true }).click();
      await expect(page.getByText('Connected as @baguette_test_bot')).toBeVisible({
        timeout: 30_000,
      });
      await expect(adminBotCard.getByText('@baguette_test_bot', { exact: true })).toBeVisible({
        timeout: 30_000,
      });

      // 3b. Configure user Telegram handle, default chat ID, and repo restrictions in Settings → Integrations.
      await page.goto('/settings?tab=telegram');
      const tgSection = telegramSettingsSection(page);
      await expect(tgSection).toBeVisible({ timeout: 30_000 });
      await expect(tgSection.getByText(INTEGRATION_NAME)).toBeVisible({ timeout: 30_000 });
      await expect(tgSection.getByRole('link', { name: /@baguette_test_bot/ })).toBeVisible();
      await expect(tgSection.getByText(/Open any configured bot/)).toBeVisible();

      await tgSection.getByLabel('Your Telegram handle').fill('@adrien');
      await tgSection
        .locator('form')
        .filter({ has: page.getByLabel('Your Telegram handle') })
        .getByRole('button', { name: 'Save', exact: true })
        .click();
      await expect(tgSection.getByText('Saved').first()).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          async () => {
            const res = await page.request.get('/api/user-telegram-settings');
            if (!res.ok()) return null;
            const body = await res.json();
            const row = Array.isArray(body) ? body[0] : (body.data ?? body);
            return row?.telegram_username ?? null;
          },
          { timeout: 15_000 }
        )
        .toMatch(/adrien/i);

      await tgSection.getByLabel(/Chat ID/).fill(TEST_CHAT_ID);
      await tgSection.getByLabel('Selected repositories').check();

      const allowedCheckbox = tgSection
        .locator('label')
        .filter({ hasText: allowedRepoName })
        .locator('input[type="checkbox"]');
      const blockedCheckbox = tgSection
        .locator('label')
        .filter({ hasText: blockedRepoName })
        .locator('input[type="checkbox"]');
      await expect(allowedCheckbox).toBeVisible();
      await expect(blockedCheckbox).toBeVisible();
      await allowedCheckbox.check();
      await expect(allowedCheckbox).toBeChecked();
      await expect(blockedCheckbox).not.toBeChecked();

      await tgSection
        .locator('form')
        .filter({ has: page.getByLabel(/Chat ID/) })
        .getByRole('button', { name: 'Save', exact: true })
        .click();
      await expect(tgSection.getByText('Saved')).toBeVisible({ timeout: 30_000 });

      // 4. Outbound MCP from a regular repo session.
      await startMockBuilderSession(page, allowedRepoId, MOCK_E2E_TELEGRAM_SEND_PROMPT);
      const repoSessionId = await e2eNumericSessionId(parseSessionIdFromUrl(page.url()));

      const outboundMsg = await mockTelegram.waitForSentMessage((m) =>
        m.text.includes(MOCK_E2E_TELEGRAM_OUTBOUND_TEXT)
      );
      expect(outboundMsg.chat_id).toBe(TEST_CHAT_ID);
      expect(outboundMsg.text).toContain(escapeGithubHashRefs(`via baguette#${repoSessionId}`));
      expect(outboundMsg.text).toContain(`/sessions/${repoSessionId}`);

      // 5. Inbound Telegram message -> unlinked handle ignored; linked @adrien handle creates Global session + Telegram prompt + repo restrictions + turn-end reply.
      mockTelegram.pushUpdate({
        chatId: '999999',
        from: { id: 9999, is_bot: false, first_name: 'Stranger', username: 'stranger_tg' },
        text: 'Unauthorized handle should be ignored',
      });
      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        from: { id: 4242, is_bot: false, first_name: 'Adrien', username: 'adrien' },
        text: `${MOCK_E2E_TELEGRAM_INBOUND_MCP_PROMPT} blocked_repo_id=${blockedRepoId}`,
      });

      await expect
        .poll(
          async () => {
            const sessions = await listIntegrationSessions(page, integrationId);
            return sessions.length;
          },
          { timeout: 90_000 }
        )
        .toBeGreaterThan(0);

      const inboundReply = await mockTelegram.waitForSentMessage(
        (m) => m.text.includes(MOCK_E2E_TELEGRAM_INBOUND_REPLY),
        90_000
      );
      expect(inboundReply.chat_id).toBe(TEST_CHAT_ID);

      let telegramSessionId;
      await expect
        .poll(
          async () => {
            const sessions = await listIntegrationSessions(page, integrationId);
            telegramSessionId = sessions[0]?.id ?? null;
            return telegramSessionId;
          },
          { timeout: 30_000 }
        )
        .not.toBeNull();

      const sessionsAfterInbound = await listIntegrationSessions(page, integrationId);
      expect(sessionsAfterInbound).toHaveLength(1);
      expect(mockTelegram.getSentMessages().some((m) => m.chat_id === '999999')).toBe(false);

      await waitForPrimaryBuilderCompleted(page, telegramSessionId);
      // Turn-end delivery sent exactly one message to Telegram (no duplicate)
      await page.waitForTimeout(500);
      const repliesSent = mockTelegram
        .getSentMessages()
        .filter((m) => m.text.includes(MOCK_E2E_TELEGRAM_INBOUND_REPLY));
      expect(repliesSent).toHaveLength(1);

      // 6. Session isolation & dedicated filter UI.
      // All sessions and Global group integration sessions under a collapsed toggle.
      await page.goto('/');
      await expect(
        page.locator(`[data-testid="mini-session-entry"][data-session-id="${repoSessionId}"]`)
      ).toBeVisible({ timeout: 30_000 });
      await expandIntegrationSessionGroup(page, integrationId);
      const allSessionsTelegramEntry = page.locator(
        `[data-testid="mini-session-entry"][data-session-id="${telegramSessionId}"]`
      );
      await expect(allSessionsTelegramEntry).toBeVisible({ timeout: 30_000 });
      await expect(
        allSessionsTelegramEntry.locator('[data-testid="session-integration-icon"]')
      ).toHaveCount(0);

      await page.goto('/global');
      await expect(page.locator('nav').getByRole('button', { name: 'Global' })).toBeVisible({
        timeout: 30_000,
      });
      await expandIntegrationSessionGroup(page, integrationId);
      const globalTelegramEntry = page.locator(
        `[data-testid="mini-session-entry"][data-session-id="${telegramSessionId}"]`
      );
      await expect(globalTelegramEntry).toBeVisible({ timeout: 30_000 });
      await expect(
        globalTelegramEntry.locator('[data-testid="session-integration-icon"]')
      ).toHaveCount(0);

      // Clicking the integration session in Global opens it under /global/sessions/:id
      // with a clickable integration badge in the header and an Integration section in Details.
      await globalTelegramEntry.click();
      await expect(page).toHaveURL(new RegExp(`/global/sessions/${telegramSessionId}$`), {
        timeout: 30_000,
      });
      const headerBadge = page.locator('[data-testid="session-integration-badge"]');
      await expect(headerBadge).toBeVisible({ timeout: 30_000 });
      await expect(headerBadge).toContainText(INTEGRATION_NAME);

      await openSessionViewTab(page, 'Details');
      await expect(page.getByRole('heading', { name: 'Integration' })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText(TEST_CHAT_ID).first()).toBeVisible();
      await expect(page.getByText('Adrien (@adrien)').first()).toBeVisible();
      await expect(page.getByText(allowedRepoName).first()).toBeVisible();

      // Clicking the header integration badge switches to the dedicated integration filter.
      await headerBadge.click();
      await expect(page).toHaveURL(
        new RegExp(`/integrations/${integrationId}/sessions/${telegramSessionId}$`),
        { timeout: 30_000 }
      );

      // Open the navbar scope/repo picker dropdown and verify "Telegram Adrien" is listed.
      await page.locator('nav').getByRole('button', { name: INTEGRATION_NAME }).click();
      const scopeDialog = page.getByRole('dialog', { name: 'Choose repository' });
      await expect(scopeDialog).toBeVisible();
      const telegramScopeOption = scopeDialog.getByRole('button', { name: INTEGRATION_NAME });
      await expect(telegramScopeOption).toBeVisible();
      await expect(telegramScopeOption.locator('svg')).toBeVisible();
      await telegramScopeOption.click();

      await expect(page).toHaveURL(new RegExp(`/integrations/${integrationId}$`), {
        timeout: 30_000,
      });

      const telegramSidebarEntry = page.locator(
        `[data-testid="mini-session-entry"][data-session-id="${telegramSessionId}"]`
      );
      await expect(telegramSidebarEntry).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-testid="mini-session-entry"]')).toHaveCount(1);

      // Open the Telegram session and verify chat tool calls + system prompt restrictions.
      await telegramSidebarEntry.click();
      await expect(page).toHaveURL(
        new RegExp(`/integrations/${integrationId}/sessions/${telegramSessionId}$`),
        { timeout: 30_000 }
      );
      await expect(page.getByText(MOCK_E2E_TELEGRAM_INBOUND_REPLY)).toBeVisible({
        timeout: 30_000,
      });

      const workGroup = page.getByRole('button', { name: /Worked( for .*)? · \d+ calls?/ }).first();
      if (await workGroup.isVisible().catch(() => false)) {
        await workGroup.click();
      }
      await expect(page.getByText('ListRepos').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('CreateSession').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('TelegramSendMessage')).toHaveCount(0);

      const messages = await listSessionMessages(page, telegramSessionId);
      const parsedMessages = messages.map((row) => ({ row, parsed: parseMessageJson(row) }));

      const systemPromptEntry = parsedMessages.find(
        ({ row, parsed }) =>
          (row.type === 'system' && row.subtype === 'prompt') ||
          (parsed?.type === 'system' && parsed?.subtype === 'prompt')
      );
      expect(systemPromptEntry).toBeTruthy();
      const systemPromptContent = systemPromptEntry.parsed?.content ?? '';
      expect(systemPromptContent).toContain(INTEGRATION_NAME);
      expect(systemPromptContent).toContain(TEST_CHAT_ID);
      expect(systemPromptContent).toContain('Repository restrictions');
      expect(systemPromptContent).toContain(allowedRepoName);
      expect(systemPromptContent).not.toContain(blockedRepoName);

      const listReposEntry = parsedMessages.find(
        ({ parsed }) =>
          parsed?.type === 'tool_call' &&
          (parsed?.name === 'mcp__baguette__ListRepos' || parsed?.args?.tool === 'ListRepos')
      );
      expect(listReposEntry).toBeTruthy();
      const returnedRepos = listReposEntry.parsed?.result?.data?.repos ?? [];
      expect(returnedRepos.map((r) => r.id)).toEqual([allowedRepoId]);
      expect(returnedRepos.map((r) => r.full_name)).toEqual([allowedRepoName]);

      const createSessionEntry = parsedMessages.find(
        ({ parsed }) =>
          parsed?.type === 'tool_call' &&
          (parsed?.name === 'mcp__baguette__CreateSession' ||
            parsed?.args?.tool === 'CreateSession')
      );
      expect(createSessionEntry).toBeTruthy();
      expect(createSessionEntry.parsed?.result?.status).toBe('error');
      const createErrorText =
        createSessionEntry.parsed?.result?.data?.error ??
        createSessionEntry.parsed?.result?.error_message ??
        createSessionEntry.parsed?.result?.content ??
        '';
      expect(createErrorText).toContain(`Repository ${blockedRepoId} is not allowed`);

      // 7. Follow-up continuation inside the auto-created topic thread (same active session).
      const firstTopicId = mockTelegram.getCreatedTopics()[0]?.message_thread_id;
      expect(firstTopicId).toBeTruthy();

      await page.goto(`/integrations/${integrationId}`);
      await expect(page.locator('[data-testid="mini-session-entry"]')).toHaveCount(1, {
        timeout: 30_000,
      });

      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        messageThreadId: firstTopicId,
        text: MOCK_E2E_QUICK_TURN_PROMPT,
      });

      const fallbackMsg = await mockTelegram.waitForSentMessage((m) =>
        m.text.includes(MOCK_E2E_QUICK_TURN_SUMMARY)
      );
      expect(fallbackMsg.chat_id).toBe(TEST_CHAT_ID);
      expect(fallbackMsg.message_thread_id).toBe(firstTopicId);
      await waitForPrimaryBuilderCompleted(page, telegramSessionId);
      await expect(page.locator('[data-testid="mini-session-entry"]')).toHaveCount(1);
      const sessionsAfterFollowUp = await listIntegrationSessions(page, integrationId);
      expect(sessionsAfterFollowUp).toHaveLength(1);

      // 7b. Renaming the session label automatically renames the Telegram topic via editForumTopic.
      const renameRes = await page.evaluate(
        async ({ id }) => {
          const res = await fetch(`/api/sessions/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label: 'Renamed Telegram Thread' }),
          });
          return res.ok;
        },
        { id: telegramSessionId }
      );
      expect(renameRes).toBe(true);
      await expect
        .poll(() => mockTelegram.getEditedTopics().length, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1);
      expect(mockTelegram.getEditedTopics().at(-1)).toMatchObject({
        chat_id: TEST_CHAT_ID,
        message_thread_id: firstTopicId,
        name: 'Renamed Telegram Thread',
      });

      // 8. /id command and auto-thread creation from a new main-chat message (no /new or /session needed).
      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        text: '/id',
      });
      const idMsg = await mockTelegram.waitForSentMessage(
        (m) => m.message_id > fallbackMsg.message_id && m.text.includes(TEST_CHAT_ID)
      );
      expect(idMsg.chat_id).toBe(TEST_CHAT_ID);

      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        text: MOCK_E2E_QUICK_TURN_PROMPT,
      });
      const secondTopicReply = await mockTelegram.waitForSentMessage(
        (m) =>
          m.message_id > idMsg.message_id &&
          m.message_thread_id != null &&
          m.message_thread_id !== firstTopicId &&
          m.text.includes(MOCK_E2E_QUICK_TURN_SUMMARY)
      );
      expect(secondTopicReply.chat_id).toBe(TEST_CHAT_ID);
      const createdTopics = mockTelegram.getCreatedTopics();
      expect(createdTopics).toHaveLength(2);
      expect(secondTopicReply.message_thread_id).toBe(createdTopics[1].message_thread_id);

      await expect(page.locator('[data-testid="mini-session-entry"]')).toHaveCount(2, {
        timeout: 30_000,
      });
      const sessionsAfterSecond = await listIntegrationSessions(page, integrationId);
      expect(sessionsAfterSecond).toHaveLength(2);

      // 8b. AskUserQuestions renders Telegram inline buttons and callback_query submits the answer.
      const secondTopicId = createdTopics[1].message_thread_id;
      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        messageThreadId: secondTopicId,
        text: MOCK_E2E_ASK_QUESTION_PROMPT,
      });
      const askPromptMsg = await mockTelegram.waitForSentMessage(
        (m) =>
          m.message_id > secondTopicReply.message_id &&
          m.message_thread_id === secondTopicId &&
          m.text.includes(MOCK_E2E_ASK_QUESTION_TEXT) &&
          Array.isArray(m.reply_markup?.inline_keyboard)
      );
      const askFlowButton = askPromptMsg.reply_markup.inline_keyboard
        .flat()
        .find((btn) => btn.text === 'Ask flow');
      expect(askFlowButton?.callback_data).toBeTruthy();

      mockTelegram.pushCallbackQuery({
        chatId: TEST_CHAT_ID,
        messageId: askPromptMsg.message_id,
        messageThreadId: secondTopicId,
        data: askFlowButton.callback_data,
      });
      const askAnswerReply = await mockTelegram.waitForSentMessage(
        (m) =>
          m.message_id > askPromptMsg.message_id &&
          m.message_thread_id === secondTopicId &&
          m.text.includes(MOCK_E2E_ASK_ANSWER_SUMMARY)
      );
      expect(askAnswerReply.chat_id).toBe(TEST_CHAT_ID);
      await expect
        .poll(() => mockTelegram.getAnsweredCallbacks().length, { timeout: 10_000 })
        .toBeGreaterThanOrEqual(1);
      expect(mockTelegram.getEditedMessageTexts().at(-1)?.text).toContain('✓ Selected: Ask flow');

      // 9. /archive inside a topic thread archives the session, confirms, and closes the Telegram topic.
      mockTelegram.pushUpdate({
        chatId: TEST_CHAT_ID,
        messageThreadId: firstTopicId,
        text: '/archive',
      });
      const archiveConfirmMsg = await mockTelegram.waitForSentMessage(
        (m) =>
          m.message_id > askAnswerReply.message_id &&
          m.message_thread_id === firstTopicId &&
          m.text.includes(escapeGithubHashRefs(`Archived session #${telegramSessionId}.`))
      );
      expect(archiveConfirmMsg.chat_id).toBe(TEST_CHAT_ID);
      await expect
        .poll(() => mockTelegram.getClosedTopics().length, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1);
      expect(mockTelegram.getClosedTopics().at(-1)).toMatchObject({
        chat_id: TEST_CHAT_ID,
        message_thread_id: firstTopicId,
      });

      // 10. Restoring (unarchiving) and re-archiving via Baguette reopens and closes the Telegram topic.
      const unarchiveRes = await page.evaluate(
        async ({ id }) => {
          const res = await fetch('/api/sessions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Service-Method': 'restore',
            },
            body: JSON.stringify({ id }),
          });
          return res.ok;
        },
        { id: telegramSessionId }
      );
      expect(unarchiveRes).toBe(true);
      await expect
        .poll(() => mockTelegram.getReopenedTopics().length, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1);
      expect(mockTelegram.getReopenedTopics().at(-1)).toMatchObject({
        chat_id: TEST_CHAT_ID,
        message_thread_id: firstTopicId,
      });

      const archiveUiRes = await page.evaluate(
        async ({ id }) => {
          const res = await fetch('/api/sessions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Service-Method': 'archive',
            },
            body: JSON.stringify({ id }),
          });
          return res.ok;
        },
        { id: telegramSessionId }
      );
      expect(archiveUiRes).toBe(true);
      await expect
        .poll(() => mockTelegram.getClosedTopics().length, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(2);
      expect(mockTelegram.getClosedTopics().at(-1)).toMatchObject({
        chat_id: TEST_CHAT_ID,
        message_thread_id: firstTopicId,
      });
    } finally {
      if (integrationId) {
        await page.request.delete(`/api/integrations/${integrationId}`).catch(() => {});
      }
    }
  });
});
