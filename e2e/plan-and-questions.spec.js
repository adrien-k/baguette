import { test, expect } from './fixtures.js';
import {
  MOCK_E2E_ASK_ANSWER_SUMMARY,
  MOCK_E2E_ASK_QUESTION_PROMPT,
  MOCK_E2E_ASK_QUESTION_TEXT,
  MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT,
  MOCK_E2E_CREATE_PLAN_PROMPT,
  MOCK_E2E_PLAN_NON_INTERACTIVE_SUMMARY,
  MOCK_E2E_PLAN_RUN_SUMMARY,
} from '../shared/mock-agent-sdk.js';
import {
  createLocalRepo,
  devLogin,
  expandLatestWorkedGroup,
  expectChatTextWithReload,
  openSessionViewTab,
  saveE2eScreenshot,
  seedE2eSessionPlan,
  settleForScreenshot,
  startMockBuilderSession,
} from './helpers.js';

const WIDE_VIEWPORT = { width: 1280, height: 800 };

test.describe('mock agent plan and questions', () => {
  test('CreatePlan UI then Run the plan sends follow-up turn', async ({ page }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);
    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_CREATE_PLAN_PROMPT);

    await expect(async () => {
      await expandLatestWorkedGroup(page);
      await expect(page.getByText('Plan created')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 120_000 });
    await expect(page.getByRole('heading', { name: 'E2E mock plan' })).toBeVisible();
    await saveE2eScreenshot(page, 'plan-review-card.png', { fullPage: true });

    await seedE2eSessionPlan(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'E2E mock plan' })).toBeVisible({
      timeout: 60_000,
    });

    const planFooterLink = page.getByRole('link', { name: /E2E mock plan/i });
    await expect(planFooterLink).toBeVisible({ timeout: 30_000 });
    await planFooterLink.scrollIntoViewIfNeeded();
    await settleForScreenshot(page);
    await saveE2eScreenshot(page, 'chat-plan-footer-links.png', { fullPage: true });

    await openSessionViewTab(page, 'Plan');
    await expect(page.getByRole('button', { name: 'Run the plan' })).toBeVisible();
    await settleForScreenshot(page);
    await saveE2eScreenshot(page, 'plan-tab-run-button.png', { fullPage: true });

    await openSessionViewTab(page, 'Chat');
    await page.getByRole('button', { name: 'Run the plan' }).click();

    await expect
      .poll(
        async () => {
          await expandLatestWorkedGroup(page);
          return page.getByText(MOCK_E2E_PLAN_RUN_SUMMARY).count();
        },
        { timeout: 120_000 }
      )
      .toBeGreaterThan(0);
  });

  test('CreatePlan with interactive false continues turn without Run the plan', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);
    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT);

    await expect(page.getByText(MOCK_E2E_PLAN_NON_INTERACTIVE_SUMMARY)).toBeVisible({
      timeout: 120_000,
    });
    await expect(async () => {
      await expandLatestWorkedGroup(page);
      await expect(page.getByText('Plan created')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'E2E mock orchestration plan' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run the plan' })).toHaveCount(0);
    await saveE2eScreenshot(page, 'plan-orchestration.png', { fullPage: true });
  });

  test('AskUserQuestions UI then answer sends follow-up turn', async ({ page }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);
    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_ASK_QUESTION_PROMPT);

    await expectChatTextWithReload(page, 'The agent has a question');
    await expectChatTextWithReload(page, MOCK_E2E_ASK_QUESTION_TEXT);
    await saveE2eScreenshot(page, 'ask-user-question.png', { fullPage: true });
    await page.getByRole('button', { name: 'Plan flow' }).click();

    await expect(page.getByText(MOCK_E2E_ASK_ANSWER_SUMMARY)).toBeVisible({ timeout: 120_000 });
  });
});
