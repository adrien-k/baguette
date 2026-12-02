import { test, expect } from './fixtures.js';
import {
  CONTEXT_CLEARED_STATUS,
  CARRIED_ASSISTANT_PLACEHOLDER,
} from '../shared/context-cleared.js';
import { MOCK_E2E_LOOP_CONTEXT_PROMPT, MOCK_STANDARD_MODEL_ID } from '../shared/mock-agent-sdk.js';
import {
  createLocalRepo,
  devLogin,
  ensureMockE2eConfigs,
  listRepos,
  saveE2eScreenshot,
  settleForScreenshot,
} from './helpers.js';

const SEED = 'E2E loop seed alpha';

async function createLastMessageLoop(page, repoId, configId) {
  const repos = await listRepos(page);
  const repo = repos.find((row) => row.id === repoId);
  expect(repo?.full_name).toBeTruthy();

  const res = await page.request.post('/api/loops', {
    data: {
      name: 'E2E last message context',
      repo_full_name: repo.full_name,
      base_branch: repo.default_branch || 'master',
      prompt: MOCK_E2E_LOOP_CONTEXT_PROMPT,
      initial_message: SEED,
      schedule_type: 'manual',
      single_session: true,
      clear_context: true,
      limit_context_to_last_message: true,
      create_new_branch: false,
      agent_config_id: configId,
      model: MOCK_STANDARD_MODEL_ID,
    },
  });
  if (!res.ok()) {
    throw new Error(`create loop failed: ${res.status()} ${await res.text()}`);
  }
  return res.json();
}

async function waitForLoopSession(page, loopId) {
  let sessionId;
  await expect
    .poll(
      async () => {
        const loop = await page.request.get(`/api/loops/${loopId}`).then((r) => r.json());
        sessionId = loop.session_id;
        return sessionId ?? null;
      },
      { timeout: 60_000 }
    )
    .toBeTruthy();
  return sessionId;
}

async function builderStatus(page, sessionId) {
  const res = await page.request.get('/api/agents', {
    params: { session_id: sessionId, $limit: 20 },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  const rows = body.data ?? body;
  const builder = rows.find((agent) => agent.agent_type === 'builder');
  return builder?.status ?? 'missing';
}

async function messageCount(page, sessionId) {
  const res = await page.request.get('/api/messages', {
    params: { session_id: sessionId, $limit: 500 },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  const rows = body.data ?? body;
  return Array.isArray(rows) ? rows.length : 0;
}

async function waitForBuilderSettled(page, sessionId) {
  let status = 'missing';
  await expect
    .poll(
      async () => {
        status = await builderStatus(page, sessionId);
        return status;
      },
      { timeout: 120_000 }
    )
    .toMatch(/^(completed|failed|stopped|error)$/);
  expect(status).toBe('completed');
}

test('single-session last-message loop keeps the previous reply outside Worked', async ({
  page,
}) => {
  await devLogin(page);
  const { configA } = await ensureMockE2eConfigs(page);
  const repoId = await createLocalRepo(page);
  const loop = await createLastMessageLoop(page, repoId, configA.id);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/repos/${repoId}/loops/${loop.id}`);
  await expect(page.getByText('Include last loop message')).toBeVisible({ timeout: 30_000 });
  await settleForScreenshot(page);
  await saveE2eScreenshot(page, 'loop-last-message-overview.png');

  const runNow = page.getByRole('button', { name: 'Run now' });
  await expect(runNow).toBeEnabled();
  await runNow.click();

  const sessionId = await waitForLoopSession(page, loop.id);
  await waitForBuilderSettled(page, sessionId);

  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto(`/repos/${repoId}/sessions/${sessionId}`);
  const reply = page.getByText(SEED, { exact: true });
  await expect(reply).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Worked/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Worked/ })).not.toContainText(SEED);
  await reply.scrollIntoViewIfNeeded();
  await settleForScreenshot(page);
  await saveE2eScreenshot(page, 'loop-last-message-first-reply.png');

  const beforeSecond = await messageCount(page, sessionId);
  await page.goto(`/repos/${repoId}/loops/${loop.id}`);
  await expect(runNow).toBeEnabled();
  await runNow.click();

  await expect
    .poll(async () => messageCount(page, sessionId), { timeout: 120_000 })
    .toBeGreaterThan(beforeSecond);
  await waitForBuilderSettled(page, sessionId);

  await page.goto(`/repos/${repoId}/sessions/${sessionId}`);
  await expect(reply).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByText(CONTEXT_CLEARED_STATUS)).toBeVisible();
  await expect(page.getByText(CARRIED_ASSISTANT_PLACEHOLDER)).toBeVisible();

  const worked = page.getByRole('button', { name: /Worked/ });
  await expect(worked).toHaveCount(2);
  await expect(worked.nth(0)).not.toContainText(SEED);
  await expect(worked.nth(1)).not.toContainText(SEED);
  await expect(worked.nth(0)).not.toContainText(CARRIED_ASSISTANT_PLACEHOLDER);
  await expect(worked.nth(1)).not.toContainText(CARRIED_ASSISTANT_PLACEHOLDER);
  await page.getByText(CARRIED_ASSISTANT_PLACEHOLDER).scrollIntoViewIfNeeded();
  await settleForScreenshot(page);
  await saveE2eScreenshot(page, 'loop-last-message-carried.png');
});
