import { test, expect } from './fixtures.js';
import { titleFromPrompt } from '../shared/agent-naming.js';
import {
  createLocalRepo,
  devLogin,
  e2eNumericSessionId,
  e2eSessionRow,
  parseSessionIdFromUrl,
  saveE2eScreenshot,
  seedE2eBaguetteUserMessage,
  seedE2eCreateAgentMessageToolCall,
  seedE2eMcpUserMessage,
  startMockBuilderSession,
} from './helpers.js';

test.describe('Cross-session messaging UI', () => {
  test('renders outgoing CreateAgentMessage, incoming notifications, icons, and 12px timestamps', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await devLogin(page);
    const repoId = await createLocalRepo(page);

    const workerPrompt = `E2E worker session ${Date.now()}`;
    await startMockBuilderSession(page, repoId, workerPrompt);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const workerId = await e2eNumericSessionId(parseSessionIdFromUrl(page.url()));
    const workerLabel = titleFromPrompt(workerPrompt);
    const workerRow = await e2eSessionRow(workerId);
    const workerPrimary = await page.request
      .get('/api/agents', { params: { session_id: workerId, $limit: 10 } })
      .then((r) => r.json())
      .then((body) => (body.data ?? body).find((a) => a.is_primary));

    const orchestratorPrompt = `E2E orchestrator session ${Date.now()}`;
    await page.goto(`/repos/${repoId}`);
    await startMockBuilderSession(page, repoId, orchestratorPrompt);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const orchestratorId = await e2eNumericSessionId(parseSessionIdFromUrl(page.url()));

    const workerSender = {
      kind: 'session',
      session_id: workerId,
      session_label: workerLabel,
      repo_id: workerRow.repo_id,
      is_global: !!workerRow.is_global,
      agent_id: workerPrimary.id,
      agent_ref: workerPrimary.ref,
      agent_name: workerPrimary.name || 'Builder',
    };

    // 1. Outgoing CreateAgentMessage tool call
    await seedE2eCreateAgentMessageToolCall({
      sessionId: orchestratorId,
      targetSession: {
        id: workerId,
        label: workerLabel,
        repo_id: workerRow.repo_id,
        is_global: workerRow.is_global,
      },
      targetAgent: workerPrimary,
      text: 'Please run the unit tests and report back.',
    });

    // 2. Incoming cross-session turn-end notification
    await seedE2eBaguetteUserMessage({
      sessionId: orchestratorId,
      title: `Session "${workerLabel}" finished`,
      content: `Session "${workerLabel}" (#${workerId}) finished with status completed.\n\nLast message:\n\nAll unit tests passed.`,
      mcpSender: workerSender,
    });

    // 3. Incoming MCP message
    await seedE2eMcpUserMessage({
      targetSessionId: orchestratorId,
      content: 'Follow-up question from worker agent.',
      mcpSender: workerSender,
    });

    // 4. Same-session Baguette notification with mcpSender (should omit session name, show agent only)
    const orchestratorRow = await e2eSessionRow(orchestratorId);
    const orchestratorPrimary = await page.request
      .get('/api/agents', { params: { session_id: orchestratorId, $limit: 10 } })
      .then((r) => r.json())
      .then((body) => (body.data ?? body).find((a) => a.is_primary));
    await seedE2eBaguetteUserMessage({
      sessionId: orchestratorId,
      title: 'Subagent Helper finished',
      content: 'Same-session subagent finished.',
      mcpSender: {
        kind: 'session',
        session_id: orchestratorId,
        session_label: titleFromPrompt(orchestratorPrompt),
        repo_id: orchestratorRow.repo_id,
        is_global: !!orchestratorRow.is_global,
        agent_id: orchestratorPrimary.id,
        agent_ref: 2,
        agent_name: 'Helper',
      },
    });

    // 5. Collapsed Baguette message without mcpSender (timestamp font-size regression check)
    await seedE2eBaguetteUserMessage({
      sessionId: orchestratorId,
      title: 'Collapsed notice',
      content: 'Plain Baguette notice.',
    });

    await page.reload();

    // Expand the Worked section containing the seeded CreateAgentMessage tool call
    const workedButton = page.getByRole('button', { name: /Worked for/ }).first();
    await expect(workedButton).toBeVisible({ timeout: 30_000 });
    await workedButton.click();

    // Outgoing CreateAgentMessage block
    const outgoingBlock = page
      .locator('.border-merged\\/45')
      .filter({ hasText: 'Please run the unit tests and report back.' });
    await expect(outgoingBlock).toBeVisible({ timeout: 30_000 });
    await expect(outgoingBlock.locator('svg.lucide-arrow-up-right')).toBeVisible();
    await expect(outgoingBlock.getByText('To', { exact: true })).toBeVisible();
    const outSessionLink = outgoingBlock.getByRole('link', { name: workerLabel, exact: true });
    await expect(outSessionLink).toHaveAttribute('href', `/repos/${repoId}/sessions/${workerId}`);
    const outAgentLink = outgoingBlock.getByRole('link', {
      name: workerPrimary.name || 'Builder',
      exact: true,
    });
    await expect(outAgentLink).toHaveAttribute(
      'href',
      `/repos/${repoId}/sessions/${workerId}?agent=${workerPrimary.id}&view=chat`
    );

    // Cross-session turn-end notification
    const notifyBlock = page
      .locator('.border-brand\\/40')
      .filter({ hasText: 'All unit tests passed.' });
    await expect(notifyBlock).toBeVisible();
    await expect(notifyBlock.locator('svg.lucide-arrow-down-left')).toBeVisible();
    await expect(notifyBlock.getByText('From', { exact: true })).toBeVisible();
    const notifySessionLink = notifyBlock.getByRole('link', { name: workerLabel, exact: true });
    await expect(notifySessionLink).toHaveAttribute(
      'href',
      `/repos/${repoId}/sessions/${workerId}`
    );

    // Incoming MCP message
    const incomingMcpBlock = page
      .locator('.border-merged\\/45')
      .filter({ hasText: 'Follow-up question from worker agent.' });
    await expect(incomingMcpBlock).toBeVisible();
    await expect(incomingMcpBlock.locator('svg.lucide-arrow-down-left')).toBeVisible();

    // Same-session notification omits session name and shows only the agent link
    const sameSessionBlock = page
      .locator('.border-brand\\/40')
      .filter({ hasText: 'Same-session subagent finished.' });
    await expect(sameSessionBlock).toBeVisible();
    await expect(sameSessionBlock.getByText('From', { exact: true })).toBeVisible();
    await expect(
      sameSessionBlock.getByRole('link', { name: titleFromPrompt(orchestratorPrompt), exact: true })
    ).toHaveCount(0);
    await expect(
      sameSessionBlock.getByRole('link', { name: 'Helper', exact: true })
    ).toHaveAttribute(
      'href',
      `/repos/${repoId}/sessions/${orchestratorId}?agent=${orchestratorPrimary.id}&view=chat`
    );

    // Collapsed Baguette block timestamp should be 12px (text-xs), matching other headers
    const collapsedBlock = page
      .locator('.border-brand\\/40')
      .filter({ hasText: 'Collapsed notice' });
    await expect(collapsedBlock).toBeVisible();
    const collapsedTimeFontSize = await collapsedBlock
      .locator('span.text-xs.text-faint')
      .first()
      .evaluate((el) => getComputedStyle(el).fontSize);
    expect(collapsedTimeFontSize).toBe('12px');

    await saveE2eScreenshot(page, 'cross-session-messaging.png', { fullPage: true });

    // Collapse Worked and scroll the receiving notifications into view for a dedicated screenshot
    await workedButton.click();
    await notifyBlock.scrollIntoViewIfNeeded();
    await saveE2eScreenshot(page, 'cross-session-notifications.png', { fullPage: true });
  });
});
