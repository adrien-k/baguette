import { test, expect } from './fixtures.js';
import { MOCK_E2E_QUICK_TURN_PROMPT, MOCK_REVIEW_ISSUES } from '../shared/mock-agent-sdk.js';
import {
  confirmClearReviewerChatModal,
  createLocalRepo,
  devLogin,
  expectIssuesTabReviewerControls,
  openSessionViewTab,
  saveE2eScreenshotPath,
  screenshotIssuesTabReviewerControls,
  sessionAgentTreeRow,
  startMockBuilderSession,
} from './helpers.js';

const NARROW_VIEWPORT = { width: 390, height: 844 };
const WIDE_VIEWPORT = { width: 1280, height: 800 };

test.describe('Issues tab reset reviewer', () => {
  test('Reset removes reviewer agent but keeps issues', async ({ page }) => {
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_QUICK_TURN_PROMPT);

    await openSessionViewTab(page, 'Issues');
    await expect(page.getByRole('button', { name: 'Start review' })).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Start review' }).click();
    for (const issue of MOCK_REVIEW_ISSUES) {
      await expect(page.getByText(issue.title)).toBeVisible({ timeout: 120_000 });
    }
    await expect(page.getByText('Review in progress')).toBeHidden({ timeout: 120_000 });

    await expectIssuesTabReviewerControls(page);

    await page.setViewportSize(NARROW_VIEWPORT);
    await screenshotIssuesTabReviewerControls(
      page,
      saveE2eScreenshotPath('issues-reviewer-narrow.png'),
      {
        closeMobilePanel: true,
      }
    );

    await page.setViewportSize(WIDE_VIEWPORT);
    await screenshotIssuesTabReviewerControls(
      page,
      saveE2eScreenshotPath('issues-reviewer-wide.png')
    );

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await confirmClearReviewerChatModal(page);

    await expect(page.getByRole('button', { name: 'Start review' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page).toHaveURL(/[?&]view=review(?:&|$)/);

    for (const issue of MOCK_REVIEW_ISSUES) {
      await expect(page.getByText(issue.title)).toBeVisible();
    }

    // The reviewer row disappears from the sidebar agent tree after the reset.
    await expect(sessionAgentTreeRow(page, 'Reviewer')).toHaveCount(0);
  });
});
