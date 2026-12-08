import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from './fixtures.js';
import {
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_SESSION_FILES_OUTPUT_NAME,
  MOCK_E2E_SESSION_FILES_PROMPT,
  MOCK_E2E_SESSION_FILES_SUMMARY,
} from '../shared/mock-agent-sdk.js';
import {
  createLocalRepo,
  devLogin,
  expectMockQuickTurnComplete,
  saveE2eScreenshot,
  sendSessionChatMessage,
  startMockBuilderSession,
} from './helpers.js';

const WIDE_VIEWPORT = { width: 1280, height: 800 };

async function readDownloadText(download) {
  const filePath = await download.path();
  return fs.readFile(filePath, 'utf8');
}

test.describe('session file upload and download', () => {
  test('uploads a file, agent reads and saves output, user downloads from chat and Files tab', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);

    const repoId = await createLocalRepo(page);
    await startMockBuilderSession(page, repoId, MOCK_E2E_QUICK_TURN_PROMPT);
    await expectMockQuickTurnComplete(page);

    // Open Files tab and upload a file
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Session files' })).toBeVisible();

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bag-e2e-upload-'));
    const inputPath = path.join(tmpDir, 'input-data.txt');
    await fs.writeFile(inputPath, 'hello from e2e upload\nline 2\n', 'utf8');

    try {
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByRole('button', { name: 'Upload files' }).click(),
      ]);
      const [uploadRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/files') && r.request().method() === 'POST'),
        fileChooser.setFiles(inputPath),
      ]);
      expect(uploadRes.status()).toBe(201);
      await expect(page.getByText('Uploaded by you (1)')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('input-data.txt')).toBeVisible();

      // Ask mock agent to read the uploaded file and save an output file
      await page.getByRole('button', { name: 'Chat', exact: true }).click();
      await sendSessionChatMessage(page, MOCK_E2E_SESSION_FILES_PROMPT);

      await expect(page.getByText(MOCK_E2E_SESSION_FILES_SUMMARY)).toBeVisible({
        timeout: 120_000,
      });

      // Expand the work group to reveal the inline SaveSessionFile download card in chat
      const workGroup = page.getByRole('button', { name: /Worked for .* · \d+ calls?/ }).last();
      await expect(workGroup).toBeVisible({ timeout: 30_000 });
      await workGroup.click();

      // Download from the inline SaveSessionFile card in chat
      const chatDownloadLink = page.locator(`a[download="${MOCK_E2E_SESSION_FILES_OUTPUT_NAME}"]`);
      await expect(chatDownloadLink).toBeVisible();
      await saveE2eScreenshot(page, 'session-files-chat-card.png', { fullPage: true });
      const [chatDownload] = await Promise.all([
        page.waitForEvent('download'),
        chatDownloadLink.click(),
      ]);
      expect(chatDownload.suggestedFilename()).toBe(MOCK_E2E_SESSION_FILES_OUTPUT_NAME);
      const chatText = await readDownloadText(chatDownload);
      expect(chatText).toContain('Processed (input-data.txt):');
      expect(chatText).toContain('hello from e2e upload');

      // Switch to Files tab, reload, and verify persistence + download + delete
      await page.getByRole('button', { name: 'Files', exact: true }).first().click();
      await expect(page.getByText('Ready for download (1)')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(MOCK_E2E_SESSION_FILES_OUTPUT_NAME)).toBeVisible();

      await page.reload();
      await expect(page.getByText('Ready for download (1)')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText('Uploaded by you (1)')).toBeVisible();
      await saveE2eScreenshot(page, 'session-files-tab.png', { fullPage: true });

      const tabDownloadLink = page.locator(`a[download="${MOCK_E2E_SESSION_FILES_OUTPUT_NAME}"]`);
      const [tabDownload] = await Promise.all([
        page.waitForEvent('download'),
        tabDownloadLink.click(),
      ]);
      expect(await readDownloadText(tabDownload)).toContain('hello from e2e upload');

      await page.getByRole('button', { name: 'Delete input-data.txt' }).click();
      await expect(page.getByRole('button', { name: 'Delete input-data.txt' })).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(page.getByText('Uploaded by you')).toHaveCount(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('supports file upload and agent download in a global session', async ({ page }) => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await devLogin(page);

    await page.goto('/global');
    const composer = page.getByPlaceholder(/Ask the agent what you want to build or plan/i);
    await expect(composer).toBeVisible({ timeout: 60_000 });
    await composer.fill(MOCK_E2E_QUICK_TURN_PROMPT);
    await composer.press('Enter');
    await expect(page).toHaveURL(/\/global\/sessions\/[a-f0-9]+/, { timeout: 30_000 });
    await expectMockQuickTurnComplete(page);

    const filesTab = page.getByRole('button', { name: 'Files', exact: true }).first();
    await expect(filesTab).toBeEnabled();
    await filesTab.click();

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bag-e2e-global-upload-'));
    const inputPath = path.join(tmpDir, 'global-notes.txt');
    await fs.writeFile(inputPath, 'global session input\n', 'utf8');

    try {
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByRole('button', { name: 'Upload files' }).click(),
      ]);
      await fileChooser.setFiles(inputPath);
      await expect(page.getByText('global-notes.txt')).toBeVisible({ timeout: 30_000 });

      await page.getByRole('button', { name: 'Chat', exact: true }).click();
      await sendSessionChatMessage(page, MOCK_E2E_SESSION_FILES_PROMPT);
      await expect(page.getByText(MOCK_E2E_SESSION_FILES_SUMMARY)).toBeVisible({
        timeout: 120_000,
      });

      const workGroup = page.getByRole('button', { name: /Worked for .* · \d+ calls?/ }).last();
      await expect(workGroup).toBeVisible({ timeout: 30_000 });
      await workGroup.click();

      const downloadLink = page.locator(`a[download="${MOCK_E2E_SESSION_FILES_OUTPUT_NAME}"]`);
      await expect(downloadLink).toBeVisible();
      const [download] = await Promise.all([page.waitForEvent('download'), downloadLink.click()]);
      const downloadedText = await readDownloadText(download);
      expect(downloadedText).toContain('Processed (global-notes.txt):');
      expect(downloadedText).toContain('global session input');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
