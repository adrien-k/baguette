import { test as base, expect } from '@playwright/test';
import { startWorkerServers } from './worker-server.mjs';

/**
 * Worker-isolated and theme-aware `test` re-export.
 *
 * Each Playwright worker gets its own Baguette server, Slack mock, and copy of
 * `.data-e2e/template/` on ephemeral localhost ports so specs and tests can run
 * in parallel without colliding on ports, SQLite rows, or mock state.
 *
 * When `E2E_THEME=light|dark` is set, every `page` from this fixture pre-seeds
 * `localStorage['baguette-color-scheme']` before any navigation, so `index.html`
 * applies the right theme in its inline boot script and ColorSchemeProvider
 * adopts it (dev users have no stored `color_scheme`, so nothing overrides it).
 * Screenshot helpers append a `-<theme>` suffix to file names, so a full capture
 * run produces parallel `<name>-dark.png` / `<name>-light.png` sets.
 *
 * Without `E2E_THEME` behavior is unchanged: default dark, plain file names.
 *
 * Pages created outside the fixture (e.g. `browser.newContext({ baseURL })` in
 * share tests) must pass `{ baseURL }` and call `applyE2eTheme(page)` before
 * their first navigation.
 */

export const E2E_THEME =
  process.env.E2E_THEME === 'light' || process.env.E2E_THEME === 'dark'
    ? process.env.E2E_THEME
    : null;

/** Suffix for saved screenshot names (`-dark` / `-light`) when E2E_THEME is set. */
export function e2eThemeSuffix() {
  return E2E_THEME ? `-${E2E_THEME}` : '';
}

export function applyE2eTheme(page) {
  if (!E2E_THEME) return Promise.resolve();
  return page.addInitScript((scheme) => {
    try {
      localStorage.setItem('baguette-color-scheme', scheme);
    } catch {
      // ignore private mode / blocked storage
    }
  }, E2E_THEME);
}

export const test = base.extend({
  workerServer: [
    async ({}, use, workerInfo) => {
      const server = await startWorkerServers(workerInfo.workerIndex);
      process.env.E2E_DATA_DIR = server.dataDir;
      process.env.E2E_SLACK_PORT = String(server.slackPort);
      try {
        await use(server);
      } finally {
        await server.stop();
      }
    },
    { scope: 'worker', auto: true },
  ],
  baseURL: async ({ workerServer }, use) => {
    await use(workerServer.baseURL);
  },
  page: async ({ page }, use) => {
    await applyE2eTheme(page);
    await use(page);
  },
});

export { expect };
