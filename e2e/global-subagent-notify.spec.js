import { test, expect } from './fixtures.js';
import {
  MOCK_E2E_GLOBAL_CREATE_SUBAGENT_SESSION_PROMPT,
  MOCK_E2E_GLOBAL_FOLLOWUP_SENT_SUMMARY,
  MOCK_E2E_GLOBAL_FOLLOWUP_SUBAGENT_PROMPT,
  MOCK_E2E_SUBAGENT_FOLLOWUP_DISPATCHED_SUMMARY,
  MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION,
  MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY,
  MOCK_STANDARD_MODEL_ID,
} from '../shared/mock-agent-sdk.js';
import {
  createLocalRepo,
  createPresetModel,
  devLogin,
  e2eNumericSessionId,
  parseSessionIdFromUrl,
  sendSessionChatMessage,
} from './helpers.js';

test.describe('global session -> subagent follow-up notification (mock)', () => {
  test('notifies global agent when child builder finishes handling a subagent follow-up', async ({
    page,
  }) => {
    await devLogin(page);
    await createLocalRepo(page);
    const configsRes = await page.request.get('/api/agent-configs');
    const configsBody = await configsRes.json();
    const mockConfig = (configsBody.data ?? configsBody).find((c) => c.sdk === 'mock');
    expect(mockConfig).toBeTruthy();
    await createPresetModel(page, {
      description: MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION,
      configId: mockConfig.id,
      model: MOCK_STANDARD_MODEL_ID,
    });

    // 1. Start a global session with a special prompt that triggers CreateSession
    //    (whose initial_prompt starts a subagent with notify_parent: true).
    await page.goto('/global');
    const composer = page.getByPlaceholder(/Ask the agent what you want to build or plan/i);
    await expect(composer).toBeVisible({ timeout: 60_000 });
    await expect(page.getByLabel('Loading agent and model')).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByRole('button', { name: /Mock Standard/ })).toBeVisible({
      timeout: 60_000,
    });
    await composer.fill(MOCK_E2E_GLOBAL_CREATE_SUBAGENT_SESSION_PROMPT);
    await page.getByRole('button', { name: 'Start on a new branch' }).click();

    await expect(page).toHaveURL(/\/global\/sessions\/[a-f0-9]+/, { timeout: 60_000 });
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const globalSessionId = await e2eNumericSessionId(parseSessionIdFromUrl(page.url()));

    // 2. Approve the CreateSession tool call in the global chat.
    const approveBtn = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeVisible({ timeout: 60_000 });
    await approveBtn.click();

    // Wait for the global session outcome turn and for the child repo session + subagent
    // initial turn & wake-up to settle.
    let childSessionId = null;
    await expect
      .poll(
        async () => {
          const res = await page.request.get('/api/sessions', {
            params: { is_global: false, $limit: 10 },
          });
          const body = await res.json();
          const sessions = body.data ?? body;
          const child = sessions.find((s) => !s.is_global);
          if (!child) return null;
          childSessionId = child.id;
          const agentsRes = await page.request.get('/api/agents', {
            params: { session_id: child.id, $limit: 10 },
          });
          const agentsBody = await agentsRes.json();
          const agents = agentsBody.data ?? agentsBody;
          const primary = agents.find((a) => a.is_primary);
          const sub = agents.find((a) => a.agent_type === 'subagent');
          if (!primary || !sub) return 'waiting_agents';
          if (primary.status !== 'completed' || sub.status !== 'completed') return 'running';
          return 'ready';
        },
        { timeout: 120_000 }
      )
      .toBe('ready');

    expect(childSessionId).toBeTruthy();

    // Also wait for the global session's own approval-outcome turn to finish so the
    // follow-up message starts a clean turn.
    await expect
      .poll(
        async () => {
          const res = await page.request.get('/api/agents', {
            params: { session_id: globalSessionId, $limit: 10 },
          });
          const body = await res.json();
          const agents = body.data ?? body;
          return agents.find((a) => a.is_primary)?.status;
        },
        { timeout: 60_000 }
      )
      .toBe('completed');

    // Wait for the global session to receive the Part 1 wake-up notification via its
    // persistent CreateSession(notify_parent: true) watch.
    await expect(page.getByText(MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY)).toHaveCount(1, {
      timeout: 60_000,
    });

    // Verify the "Watching" bar shows the terminal child session and unwatch it via
    // the UI confirmation modal so Part 2 specifically exercises per-turn
    // notify_parent_agent_id propagation on follow-ups.
    const watchingBar = page.getByLabel('Watched agents');
    await expect(watchingBar).toBeVisible({ timeout: 30_000 });
    await expect(watchingBar.getByText('completed')).toBeVisible({ timeout: 30_000 });
    await watchingBar.getByRole('button', { name: /^Unwatch / }).click();
    await page.getByRole('button', { name: 'Unwatch', exact: true }).click();
    await expect(watchingBar).toBeHidden({ timeout: 30_000 });

    // 3. Send a second special prompt to the global agent that sends a per-turn
    //    notify_parent follow-up to the child session, which in turn sends a follow-up
    //    to its subagent.
    await sendSessionChatMessage(page, MOCK_E2E_GLOBAL_FOLLOWUP_SUBAGENT_PROMPT);
    await expect(page.getByText(MOCK_E2E_GLOBAL_FOLLOWUP_SENT_SUMMARY)).toBeVisible({
      timeout: 120_000,
    });

    // 4. Verify the global session receives:
    //    a) the child builder's initial turn-end notification (dispatched follow-up)
    await expect(page.getByText(MOCK_E2E_SUBAGENT_FOLLOWUP_DISPATCHED_SUMMARY)).toBeVisible({
      timeout: 120_000,
    });
    //    b) the child builder's wake-up turn-end notification after the subagent finishes
    await expect(page.getByText(MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY)).toHaveCount(2, {
      timeout: 120_000,
    });
  });
});
