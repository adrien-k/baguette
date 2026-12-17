import { applyE2eTheme, test, expect } from './fixtures.js';
import {
  devLogin,
  ensureMockE2eConfigs,
  getCurrentUser,
  openSessionViewTab,
  setupAccountModelDefaults,
  slackE2eDb,
} from './helpers.js';
import {
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_QUICK_TURN_SUMMARY,
} from '../shared/mock-agent-sdk.js';

/**
 * The Slack global session against the real server, with Slack played by e2e/slack-mock.mjs: events
 * come in over Socket Mode, answers go out through the mock's Web API, and the tests read what
 * the "workspace" received.
 */

const slackUrl = () => `http://127.0.0.1:${process.env.E2E_SLACK_PORT || 3011}`;
const BOT = 'UBOT';
const ANSWER = MOCK_E2E_QUICK_TURN_SUMMARY;
/** A message the mock agent answers with a short, predictable turn. */
const ask = (text = '') => `${MOCK_E2E_QUICK_TURN_PROMPT} ${text}`.trim();

// Apps live as long as the server does, and a worker restart resets the counters: stay unique.
const RUN = Date.now().toString(36).toUpperCase();
let appCounter = 0;
let eventCounter = 0;
let tsCounter = 0;
/** A fresh Slack timestamp (thread ids and message ids). */
const nextTs = () => `1700${String((tsCounter += 1)).padStart(6, '0')}.000100`;

// ── The Slack mock ────────────────────────────────────────────────────────────────────────

const slackCalls = (request) => request.get(`${slackUrl()}/__calls`).then((r) => r.json());
const clearSlackCalls = (request) => request.delete(`${slackUrl()}/__calls`);
const mockPost = (request, path, data) => request.post(`${slackUrl()}${path}`, { data });

/** Flatten chat.postMessage payload text (markdown blocks, mrkdwn, fallback). */
function slackCallText(args) {
  if (!args || typeof args !== 'object') return '';
  const parts = [];
  if (typeof args.text === 'string') parts.push(args.text);
  if (typeof args.markdown === 'string') parts.push(args.markdown);
  let blocks = args.blocks;
  if (typeof blocks === 'string') {
    try {
      blocks = JSON.parse(blocks);
    } catch {
      blocks = [];
    }
  }
  if (Array.isArray(blocks)) {
    for (const b of blocks) {
      if (typeof b?.text === 'string') parts.push(b.text);
      else if (typeof b?.text?.text === 'string') parts.push(b.text.text);
    }
  }
  return parts.join('\n');
}

/** Messages the bot posted as answers (the mock agent's reply) in a channel thread. */
const answersIn = (calls, channel, threadTs) =>
  calls.filter(
    (c) =>
      c.method === 'chat.postMessage' &&
      c.args.channel === channel &&
      String(c.args.thread_ts) === String(threadTs) &&
      slackCallText(c.args).includes(ANSWER)
  );

const answerCount = async (request, channel, threadTs) =>
  answersIn(await slackCalls(request), channel, threadTs).length;

/** Running builders on Slack-backed global sessions (follow-ups must not steer into the previous turn). */
async function runningSlackAgentCount() {
  const count = await withDb(
    (db) =>
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM agents a
           JOIN sessions s ON s.id = a.session_id
           WHERE a.status = 'running' AND s.is_global = 1 AND s.integration_id IS NOT NULL`
        )
        .get().c
  );
  return Number(count);
}

/** Waits for the bot to have answered `count` times in a thread, then for that turn to finish. */
const expectAnswers = async (request, channel, threadTs, count = 1) => {
  await expect.poll(() => answerCount(request, channel, threadTs), { timeout: 90_000 }).toBe(count);
  await expect.poll(() => runningSlackAgentCount(), { timeout: 60_000 }).toBe(0);
};

async function waitForEnvelopeAck(request, envelopeId, timeout = 15_000) {
  await expect
    .poll(
      async () => {
        const { acks } = await request.get(`${slackUrl()}/__socket`).then((r) => r.json());
        return acks.includes(envelopeId);
      },
      { timeout }
    )
    .toBe(true);
}

/** Asserts nothing is said in Slack after the given envelopes were acknowledged. */
async function expectSilence(request, since, envelopeIds = []) {
  for (const id of envelopeIds) {
    await waitForEnvelopeAck(request, id);
  }
  await expect
    .poll(
      async () =>
        (await slackCalls(request))
          .slice(since)
          .filter((c) => ['chat.postMessage', 'chat.update'].includes(c.method)),
      { timeout: 800, intervals: [50, 100, 200] }
    )
    .toEqual([]);
}

// ── Events ────────────────────────────────────────────────────────────────────────────────

const eventPayload = (slackApp, event, eventId) => ({
  type: 'event_callback',
  api_app_id: slackApp.apiAppId,
  event_id: eventId ?? `EvE2E${RUN}-${(eventCounter += 1)}`,
  event,
});

/** Delivers an event the way Slack's Socket Mode does: as an `events_api` envelope. */
async function sendEvent(request, slackApp, event, { eventId } = {}) {
  const envelope = {
    envelope_id: `env-${RUN}-${(eventCounter += 1)}`,
    accepts_response_payload: false,
    payload: eventPayload(slackApp, event, eventId),
  };
  const res = await mockPost(request, '/__socket/send', {
    app_token: slackApp.appToken,
    envelope,
  });
  expect(res.ok()).toBe(true);
  return envelope.envelope_id;
}

const mention = (user, channel, ts, text, extra = {}) => ({
  type: 'app_mention',
  user,
  channel,
  ts,
  text: `<@${BOT}> ${text}`,
  ...extra,
});

const threadMessage = (user, channel, threadTs, text, extra = {}) => ({
  type: 'message',
  channel_type: 'channel',
  user,
  channel,
  ts: nextTs(),
  thread_ts: threadTs,
  text,
  ...extra,
});

const dmMessage = (user, channel, ts, text, extra = {}) => ({
  type: 'message',
  channel_type: 'im',
  user,
  channel,
  ts,
  text,
  ...extra,
});

// ── Baguette side ─────────────────────────────────────────────────────────────────────────

/** Adds a Slack app (as the logged-in admin) and waits for its Socket Mode connection. */
async function createSlackApp(page, { appToken } = {}) {
  const n = (appCounter += 1);
  const name = `e2e-${RUN}-${n}`;
  const token = appToken ?? `xapp-e2e-${RUN}-${n}`;
  const res = await page.request.post('/api/admin/slack', {
    data: {
      name,
      bot_token: `xoxb-e2e-${RUN}-${n}`,
      app_token: token,
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const { id } = await res.json();
  await expect
    .poll(
      async () =>
        (await page.request.get(`${slackUrl()}/__socket`).then((r) => r.json())).connections,
      { timeout: 60_000 }
    )
    .toContain(token);
  return { id, name, apiAppId: 'ASOCKET', appToken: token };
}

/** Runs `work` on the e2e database and closes it. */
function withDb(work) {
  return slackE2eDb().then((db) => {
    try {
      return work(db);
    } finally {
      db.close();
    }
  });
}

const linkSlackUser = (slackApp, slackUserId, userId) =>
  withDb((db) =>
    db
      .prepare(
        `INSERT INTO slack_user_links (integration_id, slack_user_id, user_id) VALUES (?, ?, ?)`
      )
      .run(slackApp.id, slackUserId, userId)
  );

/** A dev account like the e2e seed's `e2e-other`: dev login only signs in to users that exist. */
async function ensureDevUser(username) {
  await withDb((db) => {
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return;
    db.prepare(
      `INSERT INTO users (github_id, username, email, status, admin, onboarding_completed)
       VALUES (?, ?, ?, 'approved', 0, 1)`
    ).run(
      2_000_000_000 + Math.floor(Math.random() * 1_000_000_000),
      username,
      `${username}@baguette.local`
    );
  });
}

/**
 * Logs in as a Baguette user. Everyone but `dev` starts with no agent configuration or default
 * model; `withModel` gives them the mock agent as their default.
 */
async function signInAs(page, username, { withModel = true } = {}) {
  if (username !== 'dev') await ensureDevUser(username);
  await devLogin(page, username);
  if (withModel) {
    const { configA } = await ensureMockE2eConfigs(page);
    await setupAccountModelDefaults(page, configA);
  }
  return getCurrentUser(page);
}

/** The dev admin, an installed Slack app and Jan's linked Slack account. */
async function janWorld(page, options) {
  const jan = await signInAs(page, 'dev');
  const slackApp = await createSlackApp(page, options);
  await linkSlackUser(slackApp, 'UJAN', jan.id);
  return { jan, slackApp };
}

const globalSessionsOf = (slackApp) =>
  withDb((db) =>
    db
      .prepare('SELECT id, user_id, label, is_global FROM sessions WHERE integration_id = ?')
      .all(slackApp.id)
  );

/** What the agent received as user messages in a session (text, Slack context included). */
const userMessagesOf = (sessionId) =>
  withDb((db) =>
    db
      .prepare(`SELECT message_json FROM session_messages WHERE session_id = ? AND type = 'user'`)
      .all(sessionId)
      .map((row) => JSON.parse(row.message_json))
  );

const textOf = (message) =>
  typeof message.content === 'string' ? message.content : JSON.stringify(message.content);

const sessionIdsOf = async (slackApp) =>
  new Set((await globalSessionsOf(slackApp)).map((row) => row.id));

const newGlobalSessions = async (slackApp, beforeIds) =>
  (await globalSessionsOf(slackApp)).filter((row) => !beforeIds.has(row.id));

const soleNewGlobalSession = async (slackApp, beforeIds) => {
  const created = await newGlobalSessions(slackApp, beforeIds);
  expect(created).toHaveLength(1);
  return created[0];
};

test.describe.configure({ mode: 'serial' });

/** One Slack app + Jan link for this file (one Socket Mode connection). */
let world;

test.beforeAll(async ({ browser, workerServer }) => {
  const context = await browser.newContext({ baseURL: workerServer.baseURL });
  const page = await context.newPage();
  await applyE2eTheme(page);
  world = await janWorld(page);
  await context.close();
});

test.beforeEach(async ({ request }) => {
  await clearSlackCalls(request);
});

test.describe('Slack global session', () => {
  test.describe('the owner', () => {
    test('the first tag creates the global session, shows it working and answers in the thread', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();

      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask('please')));
      await expectAnswers(request, 'C1', thread);

      const calls = await slackCalls(request);
      const answer = answersIn(calls, 'C1', thread)[0];
      expect(slackCallText(answer.args)).toContain(ANSWER);

      // "Setting up your global session…" goes up first and comes down when the global session takes over.
      const placeholder = calls.find(
        (c) => c.method === 'chat.postMessage' && c.args.text?.includes('Setting up')
      );
      expect(placeholder).toBeTruthy();
      expect(calls.some((c) => c.method === 'chat.delete' && c.args.channel === 'C1')).toBe(true);

      // The working status appears under the thread and is cleared when the turn ends.
      const statuses = calls.filter((c) => c.method === 'assistant.threads.setStatus');
      expect(statuses[0].args).toMatchObject({ channel_id: 'C1', thread_ts: thread });
      expect(statuses[0].args.status).toContain('cooking');
      await expect
        .poll(
          async () =>
            (await slackCalls(request)).filter(
              (c) => c.method === 'assistant.threads.setStatus' && c.args.status === ''
            ).length
        )
        .toBeGreaterThan(0);
      const agentStates = (await slackCalls(request))
        .filter((c) => c.method === 'agents.sessions.setStatus')
        .map((c) => c.args.status);
      expect(agentStates).toContain('processing');
      expect(agentStates.at(-1)).toBe('active');

      // A global session owned by Jan.
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      expect(globalSession).toMatchObject({ is_global: 1, label: 'Global session' });
    });

    test('a direct message creates a private chat session and follow-ups need no mention', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const dmChannel = 'D0123ABCD';
      const first = nextTs();
      const second = nextTs();
      const answersOnDm = async () =>
        (await slackCalls(request)).filter(
          (c) =>
            c.method === 'chat.postMessage' &&
            c.args.channel === dmChannel &&
            slackCallText(c.args).includes(ANSWER)
        ).length;

      const firstEnv = await sendEvent(
        request,
        slackApp,
        dmMessage('UJAN', dmChannel, first, ask('dm'))
      );
      await waitForEnvelopeAck(request, firstEnv);
      await expect
        .poll(async () => (await newGlobalSessions(slackApp, beforeIds)).length, {
          timeout: 30_000,
        })
        .toBe(1);
      await expect.poll(() => answersOnDm(), { timeout: 90_000 }).toBe(1);
      await expect.poll(() => runningSlackAgentCount(), { timeout: 60_000 }).toBe(0);

      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const firstText = (await userMessagesOf(globalSession.id))
        .map((m) => textOf(m) ?? JSON.stringify(m))
        .join('\n');
      expect(firstText).toContain('direct message');

      await sendEvent(request, slackApp, dmMessage('UJAN', dmChannel, second, ask('follow-up')));
      await expect.poll(() => answersOnDm(), { timeout: 90_000 }).toBe(2);
      await expect.poll(() => runningSlackAgentCount(), { timeout: 60_000 }).toBe(0);
      expect(await userMessagesOf(globalSession.id)).toHaveLength(2);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(1);
    });

    test('creates one global session per thread across channels, answering where it was asked', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const places = [
        ['C1', nextTs()],
        ['C1', nextTs()],
        ['C2', nextTs()],
        ['C3', nextTs()],
      ];

      for (const [channel, thread] of places) {
        await sendEvent(request, slackApp, mention('UJAN', channel, thread, ask(channel)));
        await expectAnswers(request, channel, thread);
      }

      // Exactly one answer per place, none strayed into another thread.
      for (const [channel, thread] of places) {
        expect(await answerCount(request, channel, thread)).toBe(1);
      }
      const globalSessions = await newGlobalSessions(slackApp, beforeIds);
      expect(globalSessions).toHaveLength(places.length);

      // Each session received one message telling it where it came from.
      for (let i = 0; i < places.length; i += 1) {
        const [channel, thread] = places[i];
        const msgs = await userMessagesOf(globalSessions[i].id);
        expect(msgs).toHaveLength(1);
        expect(textOf(msgs[0])).toContain(`channel ${channel}, thread_ts ${thread}`);
      }
    });

    test('ignores untagged talk and the bot name, and answers when tagged again', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);

      const mark = (await slackCalls(request)).length;
      const silent1 = await sendEvent(
        request,
        slackApp,
        threadMessage('UJAN', 'C1', thread, ask('untagged'))
      );
      const silent2 = await sendEvent(
        request,
        slackApp,
        threadMessage('UJAN', 'C1', thread, `baguette, ${ask('by name')}`)
      );
      await expectSilence(request, mark, [silent1, silent2]);
      expect(
        await userMessagesOf((await soleNewGlobalSession(slackApp, beforeIds)).id)
      ).toHaveLength(1);

      await sendEvent(
        request,
        slackApp,
        mention('UJAN', 'C1', nextTs(), ask('tagged again'), { thread_ts: thread })
      );
      await expectAnswers(request, 'C1', thread, 2);

      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const messages = (await userMessagesOf(globalSession.id)).map(textOf);
      expect(messages[1]).not.toContain('Untagged message');
      expect(messages[1]).toContain('tagged again');
    });

    test('does not start a thread from the bot name without a tag', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const ts = nextTs();
      const mark = (await slackCalls(request)).length;
      const silentId = await sendEvent(request, slackApp, {
        type: 'message',
        channel_type: 'channel',
        user: 'UJAN',
        channel: 'C5',
        ts,
        text: `hey baguette ${ask()}`,
      });
      await expectSilence(request, mark, [silentId]);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(0);
    });

    test('shows the messages in the session as coming from Slack', async ({ page, request }) => {
      await signInAs(page, 'dev');
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask('hello')));
      await expectAnswers(request, 'C1', thread);
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);

      await page.goto(`/global/sessions/${globalSession.id}`);
      await expect(page.getByText('Slack (jan)').first()).toBeVisible({ timeout: 60_000 });
      await openSessionViewTab(page, 'Details');
      await expect(page.getByText('E2E Workspace')).toBeVisible();
    });
  });

  test.describe('what the global session is told', () => {
    test('the thread so far and the channel before it', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      const channel = 'C7';
      await mockPost(request, '/__replies', {
        channel,
        ts: thread,
        messages: [
          { ts: thread, user: 'UEVA', text: 'the checkout page is broken' },
          { ts: nextTs(), user: 'UBOB', text: 'seen it too, only on mobile' },
        ],
      });
      await mockPost(request, '/__history', {
        channel,
        messages: [
          { ts: '1699999990.000100', user: 'UBOB', text: 'unrelated lunch plans' },
          { ts: '1699999991.000100', user: 'UEVA', text: 'did the deploy finish?' },
        ],
      });

      // Tagged inside a thread that already has a conversation.
      const tagTs = nextTs();
      await sendEvent(
        request,
        slackApp,
        mention('UJAN', channel, tagTs, ask('what happened?'), { thread_ts: thread })
      );
      await expectAnswers(request, channel, thread);

      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const [first] = (await userMessagesOf(globalSession.id)).map(textOf);
      expect(first).toContain('Message from Jan Owner');
      expect(first).toContain(`Channel: #chan-${channel}`);
      expect(first).toContain('The thread so far');
      expect(first).toContain('the checkout page is broken');
      expect(first).toContain('seen it too, only on mobile');
      expect(first).toContain('The last 2 messages in the channel before this thread');
      expect(first).toContain('did the deploy finish?');
      // People appear with names, not bare ids.
      expect(first).toContain('Eva Friend');
    });

    test('a follow-up only carries what was said since the global session last spoke', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      const channel = 'C8';
      await sendEvent(request, slackApp, mention('UJAN', channel, thread, ask()));
      await expectAnswers(request, channel, thread);

      await mockPost(request, '/__replies', {
        channel,
        ts: thread,
        messages: [
          { ts: thread, user: 'UJAN', text: 'old question' },
          { ts: nextTs(), user: BOT, text: 'old answer from the bot' },
          { ts: nextTs(), user: 'UEVA', text: 'fresh remark from Eva' },
        ],
      });
      await sendEvent(
        request,
        slackApp,
        mention('UJAN', channel, nextTs(), ask('more'), { thread_ts: thread })
      );
      await expectAnswers(request, channel, thread, 2);

      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const second = textOf((await userMessagesOf(globalSession.id))[1]);
      expect(second).toContain('Other messages in the thread since your last reply');
      expect(second).toContain('fresh remark from Eva');
      expect(second).not.toContain('old question');
    });

    test('writes mentions out as names', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask('ask <@UEVA>')));
      await expectAnswers(request, 'C1', thread);
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      expect(textOf((await userMessagesOf(globalSession.id))[0])).toContain('ask Eva Friend');
    });
  });

  test.describe('other people', () => {
    test('strangers get no answer and reach nobody, tagged or not', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const before = (await slackCalls(request)).length;

      const strangerIds = [
        await sendEvent(
          request,
          slackApp,
          mention('USTRANGER', 'C1', nextTs(), ask('delete it all'), { thread_ts: thread })
        ),
        await sendEvent(request, slackApp, threadMessage('USTRANGER', 'C1', thread, ask('hello?'))),
        await sendEvent(
          request,
          slackApp,
          threadMessage('USTRANGER', 'C1', thread, `baguette ${ask('hey')}`)
        ),
      ];

      await expectSilence(request, before, strangerIds);
      expect(await userMessagesOf(globalSession.id)).toHaveLength(1);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(1);
    });

    test('a person without a Baguette account gets a private login link and nothing else', async ({
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();

      await sendEvent(request, slackApp, mention('USTRANGER', 'C1', thread, ask('hi')));

      await expect
        .poll(async () =>
          (await slackCalls(request)).filter((c) => c.method === 'chat.postEphemeral')
        )
        .toHaveLength(1);
      const [nudge] = (await slackCalls(request)).filter((c) => c.method === 'chat.postEphemeral');
      expect(nudge.args).toMatchObject({ channel: 'C1', user: 'USTRANGER' });
      expect(nudge.args.text).toContain('/api/slack/link?token=');
      expect((await slackCalls(request)).filter((c) => c.method === 'chat.postMessage')).toEqual(
        []
      );
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(0);
    });

    test('the owner decides who else is heard — and can take it back', async ({
      page,
      request,
    }) => {
      await signInAs(page, 'dev');
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      const otherThread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);

      const allow = async (usernames) => {
        await page.goto(`/global/sessions/${globalSession.id}`);
        await openSessionViewTab(page, 'Details');
        await page
          .getByRole('button', { name: 'Edit who the Slack global session listens to' })
          .click();
        const input = page.getByPlaceholder('usernames, comma separated');
        await input.fill(usernames);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(input).toBeHidden();
      };

      // Eva is not allowed yet.
      let mark = (await slackCalls(request)).length;
      const evaDenied = await sendEvent(
        request,
        slackApp,
        threadMessage('UEVA', 'C1', thread, ask('as Eva'))
      );
      await expectSilence(request, mark, [evaDenied]);

      await allow('eva');
      await expect(page.getByText('@eva')).toBeVisible();

      // Allowed: heard in the thread the global session serves, labelled as an allowed person.
      await sendEvent(
        request,
        slackApp,
        mention('UEVA', 'C1', nextTs(), ask('as Eva'), { thread_ts: thread })
      );
      await expectAnswers(request, 'C1', thread, 2);
      const received = (await userMessagesOf(globalSession.id)).map(textOf);
      expect(received.at(-1)).toContain('allowed to talk to you');
      expect(received.at(-1)).toContain('Eva Friend');

      // …but being allowed does not let them start a conversation in a thread the global session does
      // does not serve: nothing is said publicly, and no global session is created for them.
      mark = (await slackCalls(request)).length;
      const evaOtherEnv = await sendEvent(
        request,
        slackApp,
        mention('UEVA', 'C1', otherThread, ask('in another thread'))
      );
      await expectSilence(request, mark, [evaOtherEnv]);
      expect(await answerCount(request, 'C1', otherThread)).toBe(0);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(1);

      // Not allowed any more.
      await allow('');
      mark = (await slackCalls(request)).length;
      const evaAgain = await sendEvent(
        request,
        slackApp,
        threadMessage('UEVA', 'C1', thread, ask('again'))
      );
      await expectSilence(request, mark, [evaAgain]);
    });

    test('every owner has their own global session in their own thread', async ({
      page,
      request,
    }) => {
      const { jan, slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const bob = await signInAs(page, 'bob');
      await linkSlackUser(slackApp, 'UBOB', bob.id);
      const thread1 = nextTs();
      const thread2 = nextTs();

      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread1, ask('from Jan')));
      await expectAnswers(request, 'C1', thread1, 1);

      // Bob cannot hijack Jan's thread (untagged or tagged): ignored.
      const hijackMark = (await slackCalls(request)).length;
      const hijack1 = await sendEvent(
        request,
        slackApp,
        threadMessage('UBOB', 'C1', thread1, ask('hi'))
      );
      const hijack2 = await sendEvent(
        request,
        slackApp,
        mention('UBOB', 'C1', nextTs(), ask('hi tagged'), { thread_ts: thread1 })
      );
      await expectSilence(request, hijackMark, [hijack1, hijack2]);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(1);

      // Tagged in a new thread, Bob gets his own global session that answers there.
      await sendEvent(request, slackApp, mention('UBOB', 'C1', thread2, ask('from Bob')));
      await expectAnswers(request, 'C1', thread2, 1);

      const globalSessions = await newGlobalSessions(slackApp, beforeIds);
      expect(globalSessions.map((a) => a.user_id).sort()).toEqual([jan.id, bob.id].sort());
      const [jans] = globalSessions.filter((a) => a.user_id !== bob.id);
      const [bobs] = globalSessions.filter((a) => a.user_id === bob.id);
      expect((await userMessagesOf(jans.id)).map(textOf).join('\n')).not.toContain('from Bob');
      expect((await userMessagesOf(bobs.id)).map(textOf).join('\n')).not.toContain('from Jan');

      // Jan's tagged follow-up in thread1 goes only to Jan's session.
      await devLogin(page, 'dev');
      await sendEvent(
        request,
        slackApp,
        mention('UJAN', 'C1', nextTs(), ask('follow-up'), { thread_ts: thread1 })
      );
      await expectAnswers(request, 'C1', thread1, 2);
      expect(await userMessagesOf(bobs.id)).toHaveLength(1);
    });
  });

  test.describe('when it cannot start', () => {
    test('with no default builder model it says what to configure and creates nothing', async ({
      page,
      request,
    }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const carol = await signInAs(page, 'carol', { withModel: false });
      await linkSlackUser(slackApp, 'UCAROL', carol.id);
      const thread = nextTs();

      await sendEvent(request, slackApp, mention('UCAROL', 'C1', thread, ask('hi')));

      // The placeholder ("Setting up…") turns into the explanation.
      await expect
        .poll(async () =>
          (await slackCalls(request))
            .filter((c) => ['chat.update', 'chat.postMessage'].includes(c.method))
            .map((c) => c.args.text ?? '')
        )
        .toEqual(expect.arrayContaining([expect.stringContaining('Settings → Agent')]));
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(0);
      expect(await answerCount(request, 'C1', thread)).toBe(0);
    });
  });

  test.describe('the Stop button', () => {
    const stopped = (user, channel, threadTs) => ({
      type: 'agent_session_stopped',
      user,
      channel,
      thread_ts: threadTs,
    });

    test('lets the owner interrupt and puts the thread back to ready', async ({ request }) => {
      const { slackApp } = world;
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);
      const mark = (await slackCalls(request)).length;

      await sendEvent(request, slackApp, stopped('UJAN', 'C1', thread));

      await expect
        .poll(async () =>
          (await slackCalls(request))
            .slice(mark)
            .some((c) => c.method === 'agents.sessions.setStatus' && c.args.status === 'active')
        )
        .toBe(true);
    });

    test('tells anyone else, privately, that only the owner can', async ({ request }) => {
      const { slackApp } = world;
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);
      const mark = (await slackCalls(request)).length;

      await sendEvent(request, slackApp, stopped('USTRANGER', 'C1', thread));

      await expect
        .poll(async () =>
          (await slackCalls(request)).slice(mark).find((c) => c.method === 'chat.postEphemeral')
        )
        .toMatchObject({ args: { user: 'USTRANGER' } });
    });
  });

  test.describe('events that are ignored', () => {
    test('bots, edits, chatter and repeated deliveries', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);
      const thread = nextTs();
      await sendEvent(request, slackApp, mention('UJAN', 'C1', thread, ask()));
      await expectAnswers(request, 'C1', thread);
      const globalSession = await soleNewGlobalSession(slackApp, beforeIds);
      const before = (await slackCalls(request)).length;

      const ignored = [
        mention(BOT, 'C1', nextTs(), ask('the bot itself')),
        mention('UJAN', 'C1', nextTs(), ask('a bot message'), { bot_id: 'B1' }),
        threadMessage('UJAN', 'C1', thread, ask('edited'), { subtype: 'message_changed' }),
        threadMessage('UJAN', 'C1', thread, ask('deleted'), { subtype: 'message_deleted' }),
        {
          type: 'message',
          channel_type: 'channel',
          user: 'UJAN',
          channel: 'C1',
          ts: nextTs(),
          text: ask('chatter'),
        },
        threadMessage('UJAN', 'C1', nextTs(), ask('a thread it does not serve')),
        { type: 'reaction_added', user: 'UJAN' },
      ];
      const ignoredIds = [];
      for (const event of ignored) ignoredIds.push(await sendEvent(request, slackApp, event));
      await expectSilence(request, before, ignoredIds);

      // Slack redelivers an event it thinks was lost: handled once.
      const repeated = mention('UJAN', 'C1', nextTs(), ask('once'), { thread_ts: thread });
      await sendEvent(request, slackApp, repeated, { eventId: `EvRepeat${RUN}` });
      await sendEvent(request, slackApp, repeated, { eventId: `EvRepeat${RUN}` });
      await expectAnswers(request, 'C1', thread, 2);
      await expect.poll(() => answerCount(request, 'C1', thread)).toBe(2);
      expect(await userMessagesOf(globalSession.id)).toHaveLength(2);
    });
  });

  test.describe('Socket Mode', () => {
    test('connects out to Slack, acknowledges envelopes and answers', async ({ request }) => {
      const { slackApp } = world;
      const beforeIds = await sessionIdsOf(slackApp);

      const thread = nextTs();
      const envelopeId = await sendEvent(
        request,
        slackApp,
        mention('UJAN', 'C4', thread, ask('over the socket'))
      );

      await expectAnswers(request, 'C4', thread);
      const { acks } = await request.get(`${slackUrl()}/__socket`).then((r) => r.json());
      expect(acks).toContain(envelopeId);
      expect(await newGlobalSessions(slackApp, beforeIds)).toHaveLength(1);
    });
  });
});
