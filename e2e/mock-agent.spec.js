import { test, expect } from './fixtures.js';
import {
  MOCK_AGENT_COMMANDS_HEADING,
  MOCK_AGENT_SUMMARY_TEXT,
  MOCK_E2E_CREATE_PLAN_PROMPT,
  MOCK_E2E_FULL_TURN_PROMPT,
  MOCK_REVIEW_ISSUES,
} from '../shared/mock-agent-sdk.js';
import {
  createLocalRepo,
  devLogin,
  saveE2eScreenshot,
  startMockBuilderSession,
} from './helpers.js';

const WIDE_VIEWPORT = { width: 1280, height: 800 };

test.describe('mock agent chat', () => {
  test('dev login, local repo, mock session renders tool calls and summary', async ({ page }) => {
    // Tall viewport so the fullPage capture spans the whole turn group (todo chips,
    // file/write/edit/blocks and the closing summary are all visible together).
    await page.setViewportSize({ width: 1280, height: 1500 });
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId);

    await expect(page.getByText('Exercise the mock agent for e2e')).toBeVisible();
    const workGroup = page.getByRole('button', { name: /Worked for .* · \d+ calls/ });
    await expect(workGroup).toBeVisible({ timeout: 120_000 });
    await workGroup.click();
    await expect(page.getByText('ConfigRepoPrompt').first()).toBeVisible();
    await expect(page.getByText(MOCK_AGENT_SUMMARY_TEXT)).toBeVisible();
    await expect(page.getByText(MOCK_E2E_CREATE_PLAN_PROMPT)).toBeVisible();
    // Nested subagent work group currently renders with a singular "1 call".
    const nestedWorkGroup = page
      .getByRole('button', { name: /Worked( for .*)? · \d+ calls?/ })
      .nth(1);
    await expect(nestedWorkGroup).toBeVisible();
    await nestedWorkGroup.click();
    await expect(page.getByText('Exercise every tool kind').first()).toBeVisible();
    await expect(
      page
        .locator('code')
        .filter({ hasText: /sleep|mock bash/ })
        .first()
    ).toBeVisible();
    await expect(page.getByText('.baguette-mock/notes.txt').first()).toBeVisible();

    await saveE2eScreenshot(page, 'mock-agent-full-turn.png', { fullPage: true });
  });

  test('mock builder session then mock reviewer creates issues on Issues tab', async ({ page }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId);

    await expect(page.getByText(MOCK_AGENT_SUMMARY_TEXT)).toBeVisible({ timeout: 120_000 });

    await page.getByRole('button', { name: 'Issues' }).click();
    await expect(page.getByRole('button', { name: 'Start review' })).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Start review' }).click();

    for (const issue of MOCK_REVIEW_ISSUES) {
      await expect(page.getByText(issue.title)).toBeVisible({ timeout: 120_000 });
    }
    await expect(page.getByText('Review in progress')).toBeHidden({ timeout: 120_000 });

    await saveE2eScreenshot(page, 'review-issues-list.png', { fullPage: true });
  });

  test('default prompt responds with the list of commands without running tool tour', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, 'Hello mock agent');
    await page.getByRole('button', { name: 'Chat', exact: true }).click();

    await expect(page.getByText(MOCK_E2E_FULL_TURN_PROMPT)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(MOCK_AGENT_COMMANDS_HEADING.replace(/\*\*/g, ''))).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText(MOCK_AGENT_SUMMARY_TEXT)).toHaveCount(0);
  });
});
