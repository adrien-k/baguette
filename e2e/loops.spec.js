import { test, expect } from './fixtures.js';
import { createLocalRepo, devLogin, ensureMockE2eConfigs } from './helpers.js';

async function listLoops(page) {
  const res = await page.request.get('/api/loops');
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return body.data ?? body;
}

/** Selected recurrence chip uses the “warning” accent (`text-warning` in the chip styles). */
async function expectRecurrenceTabActive(page, label) {
  const tab = page.getByRole('group', { name: 'Recurrence' }).getByRole('button', {
    name: label,
    exact: true,
  });
  await expect(async () => {
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
  }).toPass({ timeout: 30_000 });
}

async function gotoLoopEditTab(page, loopId, repoId) {
  await page.goto(`/repos/${repoId}/loops/${loopId}?view=edit`);
  await expect(
    page.getByPlaceholder('Describe what the agent should do on every run...')
  ).toBeVisible({ timeout: 60_000 });
}

async function saveLoopAndWait(page, loopId) {
  const patch = page.waitForResponse(
    (res) =>
      res.request().method() === 'PATCH' && res.url().includes(`/api/loops/${loopId}`) && res.ok()
  );
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await patch;
  await expect(page.getByText('Loop saved')).toBeVisible({ timeout: 15_000 });
}

async function createRepoLoop(page, repoId, { prompt, recurrenceLabel }) {
  await page.goto(`/repos/${repoId}/loops`);
  const promptField = page.getByPlaceholder('Describe what the agent should do on every run...');
  await expect(promptField).toBeVisible({ timeout: 60_000 });
  if (recurrenceLabel) {
    await page
      .getByRole('group', { name: 'Recurrence' })
      .getByRole('button', { name: recurrenceLabel, exact: true })
      .click();
    await expectRecurrenceTabActive(page, recurrenceLabel);
  }
  await promptField.fill(prompt);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/repos\/\d+\/loops\/\d+/, { timeout: 30_000 });
  const match = page.url().match(/\/loops\/(\d+)/);
  expect(match).toBeTruthy();
  return Number(match[1]);
}

test.describe('loops: create new branch toggle (mock)', () => {
  test('is always visible, disabled for global loops, and saved for repo loops', async ({
    page,
  }) => {
    await devLogin(page);
    await ensureMockE2eConfigs(page);
    const repoId = await createLocalRepo(page);

    // Global loop: the toggle is visible but cannot be changed.
    await page.goto('/global/loops');
    const globalToggle = page.getByRole('switch', { name: 'Create new branch' });
    await expect(globalToggle).toBeVisible({ timeout: 60_000 });
    await expect(globalToggle).toBeDisabled();
    await expect(globalToggle).toHaveAttribute('aria-checked', 'false');

    // Repo loop: on by default, sits next to "Single session", and can be turned off.
    await page.goto(`/repos/${repoId}/loops`);
    const toggle = page.getByRole('switch', { name: 'Create new branch' });
    await expect(toggle).toBeVisible({ timeout: 60_000 });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    const singleSession = page.getByRole('switch', { name: 'Single session' });
    const [toggleBox, singleBox] = await Promise.all([
      toggle.boundingBox(),
      singleSession.boundingBox(),
    ]);
    expect(Math.abs(toggleBox.y - singleBox.y)).toBeLessThan(8);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    const prompt = `e2e loop same branch ${Date.now()}`;
    await page.getByPlaceholder('Describe what the agent should do on every run...').fill(prompt);
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    let loopId;
    await expect(async () => {
      const loop = (await listLoops(page)).find((l) => l.prompt === prompt);
      expect(loop).toBeTruthy();
      loopId = loop.id;
      expect(loop.create_new_branch).toBe(false);
    }).toPass({ timeout: 30_000 });

    // Re-open it for editing: the saved value is shown, and saving keeps it.
    await gotoLoopEditTab(page, loopId, repoId);
    const editToggle = page.getByRole('switch', { name: 'Create new branch' });
    await expect(editToggle).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(async () => {
      const saved = (await listLoops(page)).find((l) => l.id === loopId);
      expect(saved.create_new_branch).toBe(false);
    }).toPass({ timeout: 30_000 });
  });
});

test.describe('loops: recurrence after save and refresh', () => {
  test('persists manual, daily, and weekly in the edit form', async ({ page }) => {
    await devLogin(page);
    await ensureMockE2eConfigs(page);
    const repoId = await createLocalRepo(page);

    const cases = [
      {
        label: 'Manually',
        expectApi: (loop) => {
          expect(loop.schedule_type).toBe('manual');
          expect(loop.interval_minutes).toBeNull();
        },
        assertUi: async (p) => {
          await expect(
            p.getByText('Runs only when you click Run now — nothing is scheduled automatically.')
          ).toBeVisible();
        },
      },
      {
        label: 'Daily',
        changeTo: 'Manually',
        expectApi: (loop) => {
          expect(loop.schedule_type).toBe('daily');
          expect(loop.time_of_day).toBeTruthy();
        },
        expectSavedApi: (loop) => {
          expect(loop.schedule_type).toBe('manual');
          expect(loop.interval_minutes).toBeNull();
        },
        assertUi: async (p) => {
          await expect(p.locator('input[type="time"]').first()).toBeVisible();
        },
        assertSavedUi: async (p) => {
          await expect(
            p.getByText('Runs only when you click Run now — nothing is scheduled automatically.')
          ).toBeVisible();
        },
      },
      {
        label: 'Weekly',
        expectApi: (loop) => {
          expect(loop.schedule_type).toBe('weekly');
          expect(loop.days_of_week?.length).toBeGreaterThan(0);
        },
        assertUi: async (p) => {
          await expect(p.getByRole('button', { name: 'Mon', exact: true })).toHaveClass(
            /text-warning/
          );
        },
      },
    ];

    for (const { label, changeTo, expectApi, expectSavedApi, assertUi, assertSavedUi } of cases) {
      const prompt = `e2e loop recurrence ${label} ${Date.now()}`;
      const loopId = await createRepoLoop(page, repoId, { prompt, recurrenceLabel: label });

      await expect(async () => {
        const saved = (await listLoops(page)).find((l) => l.id === loopId);
        expect(saved).toBeTruthy();
        expectApi(saved);
      }).toPass({ timeout: 30_000 });

      await gotoLoopEditTab(page, loopId, repoId);
      await expectRecurrenceTabActive(page, label);
      await assertUi(page);

      const savedLabel = changeTo ?? label;
      if (changeTo) {
        await page
          .getByRole('group', { name: 'Recurrence' })
          .getByRole('button', { name: changeTo, exact: true })
          .click();
        await expectRecurrenceTabActive(page, changeTo);
      }
      await saveLoopAndWait(page, loopId);

      await expect(async () => {
        const saved = (await listLoops(page)).find((l) => l.id === loopId);
        expect(saved).toBeTruthy();
        (expectSavedApi ?? expectApi)(saved);
      }).toPass({ timeout: 30_000 });

      await gotoLoopEditTab(page, loopId, repoId);
      await expectRecurrenceTabActive(page, savedLabel);
      await (assertSavedUi ?? assertUi)(page);

      await page.reload();
      await expect(
        page.getByPlaceholder('Describe what the agent should do on every run...')
      ).toBeVisible({ timeout: 60_000 });
      await expectRecurrenceTabActive(page, savedLabel);
      await (assertSavedUi ?? assertUi)(page);
    }
  });
});
