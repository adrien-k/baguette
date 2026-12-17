import { test, expect } from './fixtures.js';
import { MOCK_E2E_SLOW_TURN_PROMPT, MOCK_E2E_SLOW_TURN_SUMMARY } from '../shared/mock-agent-sdk.js';
import {
  addManualBuilderAgent,
  createLocalRepo,
  devLogin,
  expandLatestWorkedGroup,
  expectMcpReadonlyComposer,
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_QUICK_TURN_SUMMARY,
  MOCK_E2E_SUBAGENT_NAME,
  MOCK_E2E_SUBAGENT_PROMPT,
  MOCK_E2E_SUBAGENT_SUMMARY,
  expectComposerAgentSwitcherSections,
  parseSessionIdFromUrl,
  saveE2eLocatorScreenshot,
  saveE2eScreenshot,
  selectAgentInTree,
  selectAgentViaComposer,
  sessionAgentTreeRow,
  expectMockQuickTurnComplete,
  sendSessionChatMessage,
  waitForNamedSessionAgent,
  sessionChatComposer,
  settleForScreenshot,
  startMockBuilderSession,
} from './helpers.js';

const MANUAL_BUILDER_NAME = 'Manual E2E builder';

test.describe('session agents (mock)', () => {
  test('composer switcher separates running and idle agents', async ({ page }) => {
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_QUICK_TURN_PROMPT);
    await expectMockQuickTurnComplete(page);

    const manualName = await addManualBuilderAgent(page, MANUAL_BUILDER_NAME);
    // The primary builder has no subagent children yet, so it has no tree row — use the composer switcher.
    await selectAgentViaComposer(page, 'Builder');
    await sendSessionChatMessage(page, MOCK_E2E_SLOW_TURN_PROMPT);
    await expect(page.getByText(MOCK_E2E_SLOW_TURN_PROMPT, { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    const dialog = await expectComposerAgentSwitcherSections(page);
    await expect(dialog.getByRole('button', { name: new RegExp(manualName) })).toBeVisible();

    await saveE2eScreenshot(page, 'composer-agent-switcher-sections.png');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Switch agent' })).toHaveCount(0);
    // The switcher can leave a different agent selected; the slow turn ran on Builder.
    await selectAgentViaComposer(page, 'Builder');
    await expect
      .poll(
        async () => {
          await expandLatestWorkedGroup(page);
          return page.getByText(MOCK_E2E_SLOW_TURN_SUMMARY).count();
        },
        { timeout: 120_000 }
      )
      .toBeGreaterThan(0);
  });

  test('sidebar highlights the open session while a subagent chat is selected', async ({
    page,
  }) => {
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_QUICK_TURN_PROMPT);
    await expectMockQuickTurnComplete(page);

    await sendSessionChatMessage(page, MOCK_E2E_SUBAGENT_PROMPT);
    await waitForNamedSessionAgent(page, MOCK_E2E_SUBAGENT_NAME);
    await expandLatestWorkedGroup(page);
    await expect(page.getByText(MOCK_E2E_SUBAGENT_SUMMARY)).toBeVisible({ timeout: 30_000 });

    await sessionAgentTreeRow(page, 'Builder').getByTestId('builder-subagents-toggle').click();
    await selectAgentInTree(page, MOCK_E2E_SUBAGENT_NAME);

    const sessionId = parseSessionIdFromUrl(page.url());
    const sessionEntry = page.locator(
      `[data-testid="mini-session-entry"][data-session-id="${sessionId}"][data-selected="true"]`
    );
    await expect(sessionEntry).toBeVisible({ timeout: 30_000 });
    await expect(sessionEntry.getByTestId('mini-session-highlight')).toHaveClass(
      /bg-control-hover/
    );

    const subagentRow = sessionAgentTreeRow(page, MOCK_E2E_SUBAGENT_NAME);
    await expect(subagentRow).toHaveAttribute('data-selected', 'true');
    await expect(subagentRow).toHaveClass(/border-faint/);
    const builderRow = sessionAgentTreeRow(page, 'Builder');
    await expect(builderRow).toHaveAttribute('data-selected', 'false');

    await settleForScreenshot(page);
    await saveE2eLocatorScreenshot(
      page.getByTestId('session-list-rail'),
      'session-highlight-with-agent-chat.png'
    );
  });

  test('manual builder, MCP subagent, and readonly chat', async ({ page }) => {
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_QUICK_TURN_PROMPT);
    await expectMockQuickTurnComplete(page);

    const manualName = await addManualBuilderAgent(page, MANUAL_BUILDER_NAME);
    await selectAgentInTree(page, manualName);
    await sendSessionChatMessage(page, MOCK_E2E_QUICK_TURN_PROMPT);
    await expect(page.getByText(MOCK_E2E_QUICK_TURN_SUMMARY)).toBeVisible({ timeout: 120_000 });

    // The primary builder has no subagent children yet — switch via the composer.
    await selectAgentViaComposer(page, 'Builder');
    await sendSessionChatMessage(page, MOCK_E2E_SUBAGENT_PROMPT);
    await waitForNamedSessionAgent(page, MOCK_E2E_SUBAGENT_NAME);
    await expandLatestWorkedGroup(page);
    await expect(page.getByText(MOCK_E2E_SUBAGENT_SUMMARY)).toBeVisible({ timeout: 30_000 });

    // The MCP subagent sits nested under its parent builder behind the subagents toggle.
    await sessionAgentTreeRow(page, 'Builder').getByTestId('builder-subagents-toggle').click();
    await expect(sessionAgentTreeRow(page, MOCK_E2E_SUBAGENT_NAME)).toBeVisible();
    await saveE2eScreenshot(page, 'session-sidebar-agent-tree.png');

    await selectAgentInTree(page, MOCK_E2E_SUBAGENT_NAME);
    await expectMcpReadonlyComposer(page);
    await saveE2eScreenshot(page, 'mcp-readonly-composer.png');

    // The primary builder is the session row itself — switch via the composer.
    await selectAgentViaComposer(page, 'Builder');
    await expect(await sessionChatComposer(page)).toBeVisible();
    await expect(
      page.getByText(
        'This agent only accepts new messages via MCP. Switch to another agent to chat in'
      )
    ).toHaveCount(0);
  });
});
