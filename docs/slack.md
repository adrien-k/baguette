# Slack integration

Baguette starts a Slack global session for every Slack thread you tag it in, and for every 1:1 DM with the bot (it starts and follows sessions for you), and agents can post to Slack on your behalf.
The integration is configured under **Settings → Integrations → Slack**; each Slack app is stored
as an `integrations` row (`type = slack`). Agents post through a
`SlackPostMessage` tool on the built-in `baguette` MCP server.

You can register multiple Slack apps (for example one bot per workspace). Slack tools are only
added to Slack global session sessions.

## Talking to Baguette from Slack

Every Slack thread you tag the bot in — and every 1:1 DM with it — gets its own **Slack global session**: a
[global session](sessions-and-agents.md) owned by you (a Baguette user who linked their Slack
account), serving only that thread or DM. Tag the bot
(`@baguette fix the flaky login test`) or message it privately and it answers right away. It never does the work itself —
it starts a session for the task (`CreateSession` — Approve / Reject as Slack buttons in the
thread; turn **Interactivity** on in the Slack app, Socket Mode delivers the clicks), tells you so, and stays free for your next message. When that session finishes or needs
an answer, the Slack global session is woken up and reports back in the thread: what happened, the
pull request link, who it needs something from. The first tag in a thread (or first DM) creates it (it is named
after the request and listed under **Integrations**); after that the thread or DM keeps talking to the
same one. A thread has at most one, owned by
whoever tagged first; someone else tagging in it is ignored unless the owner allowed them.

- **Destructive actions.** It asks first before anything destructive (stopping a child mid-work,
  deleting, force-pushing) and before starting a session on a model that costs more than its own.
  Only the owner's yes counts. These are rules in its prompt, not server checks. Archive sessions
  from the Baguette UI.
- **Who it listens to.** Only the Slack global session's owner — a logged-in Baguette user who linked their
  Slack account — and the people the owner allowed (session → **Details → Slack → Also listens
  to**, edited by the owner only). Everyone else is ignored: no reply, nothing reaches the
  agent. The one exception is a person without a linked Baguette account who tags the bot: they get
  a private, visible-only-to-them "log in to Baguette" link — unless the thread already belongs to
  someone's Slack global session, in which case they are ignored too. It runs as _its owner's_
  Baguette account (repos, GitHub token, agent defaults), so allow people you trust. Messages from
  allowed people are marked as such: it helps with the owner's work but never runs
  dangerous or destructive actions on their word.
- **When it listens.** In channels, only when tagged (`@baguette …`). Follow-ups in a thread the Slack global
  session already serves are ignored unless they tag it again. Channel chatter and messages
  that only say the bot's name are ignored. **Direct messages** do not need a tag: every message in
  a 1:1 DM with the bot goes to that chat's session (needs `im:history`, `im:read`, the `message.im`
  bot event, and **App Home → Messages Tab**). Group DMs are not treated as private chats.
- **Which model.** It works without any model setup. The Slack global session and the sessions it
  starts use your default builder model (Settings → Agent) when you set one, otherwise the newest
  Haiku, else Composer, from your agent configurations. The "Agent-created sessions and subagents"
  policy (presets only, a fixed configuration…) is not applied to it, so an empty preset list never
  blocks it. If you have no default and none of your configurations offers Haiku or Composer, the bot
  says so and points to Settings → Agent; nothing is created.
- **Which repos.** The global session picks the repository from what you wrote and asks when it is
  unclear. Under **Settings → Integrations → Slack** an app can be limited to chosen repositories;
  the Slack global session then only sees and starts sessions in those.
- **Tone.** Friendly, casual and a little funny, calls people by name, and tags (`@name`) whoever it
  needs an answer from.
- **Answers and progress.** The Slack global session's reply to a message is posted in that message's thread, for up to 30 minutes after the message (so a turn that ends a little late still lands there).
  A message that arrives while it is mid-turn gets an immediate answer. While it works, Slack's
  native working status shows under the thread (needs `assistant:write` and **Agents & AI Apps**;
  with the `agent_session_stopped` event it also has a **Stop** button that interrupts the Slack global session —
  owner only).
- **In the session chat.** Messages that come from Slack appear in the Slack global session's chat labelled
  "Slack (name)" (with an "allowed person" note when relevant); the Slack context the agent also
  received is collapsed under the message.
- **Full context with every message.** Whatever you send arrives with a "Slack context" block: who
  wrote it (name and mention), the channel (name, topic, purpose), the thread (`channel` and
  `thread_ts`, so the Slack global session can answer there later), the thread so far — or only what was said
  since the bot's last reply — plus the last two channel messages before the thread (flagged as maybe
  unrelated). Without the `users:read` scope it falls back to bare ids.
- **Who people are.** The agent sees people's real names, handles and ids, and mentions in message
  text are written out — "ask <@U2>" reaches it as "ask Eva Nováková (@eva · <@U2>)" — as are
  channels (`#dev-team`), groups, `@here` and links.
- **Reading Slack.** `SlackReadThread` reads a whole thread (or one you link), `SlackReadChannel`
  the channel history a page at a time (20 by default, up to 100), `SlackDownloadFile` any file
  in Slack. Channels the bot can see are only readable when they could be read by the owner: ones the
  global session already serves, public ones, or private ones the owner (by their linked Slack account)
  is a member of. These tools and `SlackEditMessage` exist only in Slack global session sessions.
  `SessionCost` and `SystemStats` are available to every agent.
- **Attachments.** Files attached to a message reach the agent: text-like files (json, txt, csv,
  svg, md, logs, code…) inline (up to 20 KB each), everything else — images, PDFs, archives — saved
  to disk, outside any repo. Up to five files per message, 25 MB each. Needs `files:read`.
- **Nothing sensitive in Slack.** Channel messages are visible to everyone in the company, and even a DM can be exported by workspace admins, so the Slack global session is
  told — as its most important rule — never to post secrets or anything sensitive: keys, tokens,
  passwords, `.env` or config contents, credentials, personal data, files or logs that might contain
  them. Even when asked to send such a file, it refuses and points to the session or pull request.
  Baguette also checks every message the Slack global session posts: one that looks like it contains a secret
  is blocked and replaced by that pointer.
- **Formatting.** Replies use Slack's native Markdown block (headings, lists, code blocks, tables,
  links), with a plain-text fallback.
- Bot tokens are workspace-wide: any session can post as any configured app. Treat them as shared
  credentials and scope each Slack app's channels accordingly.
- Set `LOG_LEVEL=debug` to log every inbound Slack event while troubleshooting.

## Setting up the app (token-only)

1. Go to <https://api.slack.com/apps> and click **Create New App → From scratch**. Pick a name
   (e.g. `baguette`) and your workspace.
2. Open **OAuth & Permissions** and add these **Bot Token Scopes**:

   | Scope           | Needed for                         |
   | --------------- | ---------------------------------- |
   | `chat:write`    | posting messages                   |
   | `channels:read` | resolving `#channel-name` to an id |
   | `groups:read`   | the same, for private channels     |

3. Click **Install to Workspace** and copy the **Bot User OAuth Token** (`xoxb-…`).
4. In Slack, invite the bot to every channel it should post in: `/invite @baguette`. Slack rejects
   posts to channels the bot has not joined.

## Configuring Baguette

Under **Settings → Integrations → Slack**, add an app:

- **Name** — how agents refer to this app (must be unique).
- **Bot user OAuth token** — the `xoxb-…` token. It is encrypted at rest with the instance key and
  is never returned to the browser, only a mask. Save it, then hit **Test connection** to confirm
  the workspace and bot identity.

Removing an app drops it from sessions the next time they start.

## SlackPostMessage

| Argument  |                                                                                           |
| --------- | ----------------------------------------------------------------------------------------- |
| `text`    | Message text, required (non-empty)                                                        |
| `channel` | Channel id (`C0123ABCD`) or name (`#eng`), required                                       |
| `app`     | Slack app name, optional when only one app is configured; required when there are several |

Returns `{ channel, ts, permalink, app }`. Channel names are resolved to ids once and memoised; an
unknown name comes back with the list of channels the bot can actually reach.

Message text uses Slack [mrkdwn](https://api.slack.com/reference/surfaces/formatting): `*bold*`,
`_italic_`, `` `code` ``, and `<https://url|label>` for links. Every message gets a footer linking
back to the session (`baguette#<id>`) with models used and total session cost when usage is recorded
(fallback: the session’s agent model).

Slack API failures (missing scope, bot not in channel, revoked token, …) are returned to the agent
as tool errors with a recovery hint instead of interrupting the turn.
