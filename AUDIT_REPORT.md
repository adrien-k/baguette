# Baguette Codebase Audit Report

> **Scope:** Comprehensive read-only audit of the Baguette repository (`~126.8k LOC` across `server/`, `client/src/`, and `shared/`, 120+ SQLite migrations, 32 Feathers services, 6 agent SDK plugins, and 9 Express route modules).
> **Format:** Remaining findings keep the original work-order shape (paths, evidence, copy-pasteable **Agent Dispatch Prompt**). Shipped items are summarized in Appendix A — IDs are stable and are not renumbered.
> **Status (2026-12-15):** **33 / 40 shipped** on this branch (all Security `SEC-001`–`009`, all Refactoring `REF-001`–`011`, `UX-001`–`008` + `UX-010` + `UX-011`, `FEAT-001` [subsequently removed in #891], `FEAT-003`, `FEAT-007`). **7 remain** (`FEAT-005` deferred; 6 P2 items). Line numbers in remaining orders are snapshots from the original audit and may have drifted.

---

## Executive Summary & Architecture Map

### Tech Stack

| Layer                      | Technology                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime & Packaging**    | Node.js `>=22` (ESM + `--experimental-strip-types`), npm (`package-lock.json`; pnpm only in `.baguette.yaml` for session installs), `esbuild` server bundle, Vite 6 client bundle                                                                                                                                                   |
| **Backend API & Realtime** | Express 4 (`server/index.js`) + Feathers 6 (`feathers/http` + built-in SSE transport at `/api/sse`) with deny-by-default `PUBLIC_SERVICES` allowlist                                                                                                                                                                                |
| **Database & Storage**     | SQLite via `better-sqlite3` + Knex (`server/db.js`, 120+ migrations in `server/migrations/`), AES-256-GCM field encryption (`server/lib/encrypt.js`), local `DATA_DIR` worktrees/files/images + optional S3-compatible public object storage                                                                                        |
| **Agent Runtimes**         | Self-contained SDK plugins in `server/agent-sdks/` (`claude`, `cursor`, `pi`, `antigravity`, `codex`, `mock`) mounted on `GenericAgentService` + unified ACP mapping (`acp-mapping.ts`)                                                                                                                                             |
| **External Integrations**  | Streamable HTTP MCP server (`POST /api/mcp`) + outbound HTTP/SSE MCP client with OAuth (`mcp-servers.service.js`), GitHub App OAuth/API, Slack Socket Mode bot, Telegram long-polling bot, WebAuthn Passkeys (`@simplewebauthn/server`), Docker session containers, reverse proxy (`DevProxy` for session previews & `code-server`) |
| **Frontend**               | React 19, React Router, Tailwind CSS v4 (semantic CSS custom properties in `client/src/index.css`), TanStack Query v5 (`@tanstack/react-query`) over Feathers 6 fetch+SSE client (`client/src/feathers.js`), `@floating-ui/react`, `lucide-react`, `react-hot-toast`, `react-markdown`, `mermaid`, `highlight.js`                   |
| **Testing & Quality**      | Vitest (`npm test`), Playwright E2E (`e2e/`), ESLint 9 (`npm run lint:ci`), Prettier (`npm run format:check`), TypeScript `tsc --noEmit`                                                                                                                                                                                            |

### Core Directories

```text
server/
  index.js                   # Express + HTTP server, DevProxy middleware/upgrade, route mounts, Feathers HTTP handler
  feathers.js                # Standalone Feathers v6 app + cookieAuthMiddleware + requirePublicService hook
  config.js                  # DATA_DIR, encryption.key init, PUBLIC_HOST, TRUST_PROXY_HOPS, path helpers
  routes/                    # Express routes: auth, mcp, mcp-oauth, slack, settings, images, session-images, session-files
  services/feathers/         # 32 Feathers services + hooks.js + shared-access.js + public-services.js + realtime.js
  services/                  # Domain services: github.js, task.js, dev-proxy.js, docker-session.js, slack/, telegram*, mcp/tools/
  agent-sdks/                # Registry + GenericAgentService + ACP client/driver + claude/cursor/pi/antigravity/codex/mock
  migrations/                # 120+ Knex SQLite migrations (001_initial.js .. 120_users_global_defaults.js)
  lib/                       # encrypt.js, webauthn.js, client-ip.js, github-app-manifest.js, feathers-http-auth.js, sse-manager.js
client/src/
  App.jsx                    # Router, Nav, ProtectedRoute, provider stack, ThemedToaster
  feathers.js                # Feathers 6 fetch+SSE client & service exports
  queries/                   # Query key factory (keys.js), sseCacheBridge.js, reconnectResync.js
  context/                   # SessionsContext, RepoContext, IntegrationsContext, AgentConfigContext, CurrentUserContext
  pages/                     # Session.jsx (1.8k LOC), session/*View.jsx, Settings.jsx, settings/*, Admin.jsx, Usage, System, Login
  components/                # 100+ UI primitives, modals, chat blocks, BuilderForm.jsx (1.4k LOC)
shared/                      # Isomorphic helpers shared between server & client (message types, session scope/sharing, MCP parsing)
```

### Data Flow Overview

```mermaid
flowchart LR
  Browser["Browser (React 19 + TanStack Query)"]
  Proxy["DevProxy (Subdomains: session-*, code)"]
  Express["Express 4 (Auth, MCP, Files, Images, Slack)"]
  Feathers["Feathers v6 HTTP + SSE (/api/*)"]
  Hooks["Auth & Scope Hooks (requireUser, shared-access)"]
  SQLite[("SQLite (better-sqlite3 / Knex)")]
  Agents["Agent SDK Plugins (Claude, Cursor, Pi, ACP)"]
  MCP["Baguette MCP Server (In-session & /api/mcp)"]
  External["GitHub API / Slack / Telegram / Outbound MCP"]

  Browser -- "Cookie: userId (signed)" --> Express
  Browser -- "REST + /api/sse" --> Feathers
  Browser -- "Cookie: baguette_proxy" --> Proxy
  Proxy -- "HTTP / WS loopback" --> DevServer["Session Devserver / code-server"]
  Express --> Feathers
  Feathers --> Hooks --> SQLite
  Feathers -- "SSE channel publish" --> Browser
  Feathers --> Agents
  Agents -- "Tool calls" --> MCP --> Feathers
  Feathers --> External
```

### Security Threat Model

> **Core trust boundary:** Baguette treats **any approved user** (`status === 'approved'`) as having **host-root-equivalent trust** on the underlying host (consistent with coding agents and `code-server` already providing shell access). The `admin` / `owner` flags are a **UX and organizational feature**, not a security boundary against approved users.
>
> **Real security boundaries audited in Section 1:**
>
> 1. **Anonymous / unauthenticated internet visitors** → must never obtain approved-user access, enumerate invites, brute-force auth, or hijack an approved user's session.
> 2. **Pending and revoked users (`status !== 'approved'`)** → must be completely blocked from all APIs, previews, integrations (Telegram/Slack), and background loops.
> 3. **Untrusted external origins, preview devservers (`session-*.<domain>`), and third-party repos/plugins** → must never escalate to an approved user's session, exfiltrate server secrets, or silently escape an opt-in Docker container.
> 4. **Data-at-rest & server-secret hygiene** → SQLite secrets encrypted at rest for backups; server-only credentials stripped from agent/task subprocesses per `docs/security.md`.

---

## Status

|                            |                                                                                        Count |
| -------------------------- | -------------------------------------------------------------------------------------------: |
| **Original work orders**   |                                                                                           40 |
| **Shipped on this branch** | **33** (SEC-001–009, REF-001–011, UX-001–008, UX-010, UX-011, FEAT-001*, FEAT-003, FEAT-007) |
| **Remaining**              |                                                                                        **7** |
| Open security findings     |                                                                                        **0** |
| Open refactoring findings  |                                                                                        **0** |

_\*`FEAT-001` shipped on this branch and was subsequently removed in PR #891 (`127_drop_github_webhooks.js`)._

All Security (`SEC-001`–`009`), all Refactoring (`REF-001`–`011`), almost all UI/UX (`UX-001`–`008`, `UX-010`, `UX-011`), Storage Hygiene (`FEAT-007`), and Spend Budgets (`FEAT-003`) are **done**. Only optional product features (`FEAT-002`, `FEAT-004`, `FEAT-005`, `FEAT-006`, `FEAT-008`, `FEAT-009`) and Settings/Admin IA (`UX-009`) remain.

### Recommended sequence

1. **Deferred P0 (optional):** `FEAT-005` (raw SDK turn event debugger + redacted transcript export — intentionally skipped for now).
2. **P2:** pick one product theme — search (`FEAT-002`), remote control (`FEAT-004`), or session/settings UX (`UX-009` / `FEAT-006` / `FEAT-008` / `FEAT-009`).

Do **not** reopen shipped IDs unless a regression is found. Do **not** renumber remaining IDs.

### Deferred P0 — Optional quick win

| ID           | Sev    | Effort | Title                                                      | Why later                                         |
| ------------ | ------ | ------ | ---------------------------------------------------------- | ------------------------------------------------- |
| **FEAT-005** | MEDIUM | S      | Expose `agent-events/*.jsonl` + redacted transcript export | Files already exist; skipped in current P0/P1 run |

### P2 — Product (pick a theme)

| ID           | Sev    | Effort | Title                                              | Why now                                         |
| ------------ | ------ | ------ | -------------------------------------------------- | ----------------------------------------------- |
| **FEAT-002** | HIGH   | M      | Cmd+K palette + SQLite FTS5 workspace search       | Best remaining product leverage                 |
| **FEAT-004** | HIGH   | M      | Scoped PATs, outbound webhooks, remote CLI         | Unlocks automation without browser cookies      |
| **UX-009**   | MEDIUM | M      | Shared SettingsShell; split GlobalSettingsSections | Settings/Admin IA                               |
| **FEAT-006** | MEDIUM | M      | Isolated subagent diffs, per-agent cost, timeline  | Multi-agent sessions are hard to inspect today  |
| **FEAT-008** | MEDIUM | S      | Parameterized session templates + fork             | Parallel A/B without cloning by hand            |
| **FEAT-009** | MEDIUM | M      | Optional PTY web terminal                          | Mobile/no-codeserver shell; optional native dep |

---

## Remaining work orders

> Full original write-ups. Dispatch prompts are unchanged. Grouped by priority, not by original pillar.

### Deferred P0 — Optional quick win

### [ID: FEAT-005] Turn Event Debugger (`agent-events/*.jsonl`), Redacted Transcript Export, and Expiring Shareable Read-Only Snapshots

- **Category:** Feature
- **Severity / Impact:** MEDIUM
- **Effort:** S (< 1 hr)
- **Target Files:** `server/services/agent-event-log.js`, `server/services/feathers/sessions.service.js`, `client/src/pages/session/LogsView.jsx`, `client/src/pages/session/DetailsView.jsx`
- **Problem / Opportunity:**
  `server/services/agent-event-log.js` already writes raw SDK event streams (`{ at, event }`) per turn to `<sessionDir>/agent-events/<channel>-<turnId>.jsonl` — and `AGENTS.md` specifically instructs developers to inspect these files when debugging agent turns — yet **no API or UI exposes them**. `LogsView.jsx` only displays normalized `session_messages` rows without search or type filtering, and there is **no** Markdown/JSON transcript export (with secret redaction) or expiring public read-only snapshot link for sharing traces with non-users in PRs or postmortems.
- **Proposed Solution:**
  1. Add custom methods `listEventLogs` and `getEventLog` (with strict filename allowlist `/^(chat|review)-[A-Za-z0-9_-]+\.jsonl$/` to prevent path traversal, bounded line slicing, and computed `delta_ms` between events) plus `exportTranscript` (`format: 'markdown' | 'json'`, redacting any secret values from the user's/global `secrets` table) on `sessions.service.js`.
  2. Enhance `LogsView.jsx` with a search/type filter bar and a **"Raw SDK Events"** turn inspector tab with event-type filters, millisecond latency deltas, and one-click JSONL download.
  3. Add an **"Export Transcript (Markdown / JSON)"** menu in `DetailsView.jsx` (and optionally a `session_share_links` table + read-only `/shared-snapshot/:token` route with expiry & revocation).
- **Agent Dispatch Prompt:**
  > Add a Raw SDK Turn Event Debugger to `LogsView.jsx` and redacted Markdown/JSON transcript export to `DetailsView.jsx`.
  >
  > 1. Add internal helper functions in `server/services/agent-event-log.js` to safely list and paginate JSONL event files for a session, strictly validating filenames against `/^(chat|review)-[A-Za-z0-9_-]+\.jsonl$/` and computing `delta_ms` between consecutive timestamps.
  > 2. Expose `listEventLogs`, `getEventLog`, and `exportTranscript` (`{ id, format: 'markdown' | 'json' }`) as custom methods on `sessions.service.js` (using `resolveSessionFromData`, returning `snake_case`). In `exportTranscript`, assemble session metadata, plan markdown, chat turns, issues, and usage totals, and scrub any exact matches of the session owner's/global decrypted `secrets` values (length >= 6) before returning.
  > 3. Update `client/src/pages/session/LogsView.jsx` to add message search/filter controls and a "Raw SDK Events" view showing turn files, event-type chips, `delta_ms` timings, formatted JSON payloads, and JSONL download.
  > 4. Add "Export Markdown" and "Export JSON" download buttons to `client/src/pages/session/DetailsView.jsx`.
  > 5. Add backend tests verifying path-traversal rejection (`../` filenames return `400`), secret redaction in `exportTranscript`, and pagination in `getEventLog`. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - `getEventLog` rejects any filename containing `..`, `/`, or non-matching patterns with `400`.
  - `exportTranscript` redacts stored secret values and outputs clean GFM Markdown and JSON.
  - Users can inspect raw turn events and timing deltas directly inside `LogsView.jsx` without SSH access.

---

### P2 — Product

### [ID: FEAT-002] Global Command Palette (`Cmd+K`) & SQLite FTS5 Cross-Session Full-Text Search

- **Category:** Feature
- **Severity / Impact:** HIGH
- **Effort:** M (1–4 hrs)
- **Target Files:** `server/services/feathers/index.js`, `server/services/feathers/public-services.js`, `server/services/feathers/shared-access.js`, `server/services/mcp/tools/search-sessions.js`, `client/src/App.jsx`, `client/src/feathers.js`, `client/src/queries/keys.js`
- **Problem / Opportunity:**
  Currently, dashboard filtering and `SearchSessions` (`server/services/mcp/tools/search-sessions.js`, `sessions.service.js:L3712`) only run `LIKE '%term%'` against `sessions.label` and `sessions.initial_prompt`. Users and global orchestrators have **no** way to search inside `session_messages`, `session_plans`, `session_issues`, `session_todos`, or `session_files`, and the UI has **no** global keyboard command palette (`Cmd+K` / `Ctrl+K`). `better-sqlite3` already ships with SQLite **FTS5** built in.
- **Proposed Solution:**
  1. Add a Knex migration creating `search_documents` + `search_fts` (SQLite FTS5 virtual table indexing `entity_type`, `entity_id`, `session_id`, `title`, `body`) with backfill for existing sessions, messages, plans, issues, todos, and files.
  2. Create `server/services/search-index.js` (text extraction from `message_json`, plans, issues, todos, filenames) and a Feathers service `server/services/feathers/search.service.js` (`find` method with `requireUser`, enforcing `sessions.user_id = ? OR sessions.is_shared = 1`, returning `snake_case` BM25-ranked results + FTS5 `snippet()` highlights).
  3. Sync the index from Feathers `after` hooks on `sessions`, `messages`, `session-plans`, `session-issues`, `session-todos`, and `session-files`, and expose full-text search via an `include_content` option on `SearchSessions` (or a new `SearchWorkspace` MCP tool).
  4. Mount an accessible `client/src/components/CommandPalette.jsx` (`Cmd+K` / `Ctrl+K`) in `App.jsx` combining instant actions (New session, New loop, Switch repo, Usage, System, Settings) with debounced TanStack Query FTS5 results that deep-link straight to the matching session tab.
- **Agent Dispatch Prompt:**
  > Implement SQLite FTS5 cross-session full-text search and a global `Cmd+K` / `Ctrl+K` Command Palette.
  >
  > 1. Add a Knex migration creating `search_documents` (`id`, `entity_type`, `entity_id`, `session_id`, `title`, `body`, `updated_at`) and an FTS5 virtual table `search_fts`, plus a backfill for existing `sessions`, `session_messages` (text blocks from `message_json`), `session_plans`, `session_issues`, `session_todos`, and `session_files`.
  > 2. Create `server/services/search-index.js` (pure text extractors + FTS query sanitizer) and `server/services/feathers/search.service.js` (registered in `feathers/index.js`, `public-services.js`, and `client/src/feathers.js`) with `requireUser` and strict session visibility filtering (`sessions.user_id = viewerId OR sessions.is_shared = 1`). Return `snake_case` items (`entity_type`, `entity_id`, `session_id`, `session_label`, `title`, `snippet`, `rank`).
  > 3. Keep `search_fts` updated in `after` hooks on `sessions`, `messages`, `session-plans`, `session-issues`, `session-todos`, and `session-files`.
  > 4. Add `searchKeys` to `client/src/queries/keys.js` and build `client/src/components/CommandPalette.jsx` (using `<Modal>` / `@floating-ui/react` focus management, `Cmd+K`/`Ctrl+K` shortcut, arrow-key navigation, quick actions + grouped search hits deep-linking to `/sessions/:id?...`). Mount it in `client/src/App.jsx`.
  > 5. Add backend tests verifying FTS5 matching, snippet generation, and strict cross-user isolation (User B never sees hits from User A's private sessions), plus client tests for keyboard open/navigation. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - Searching a phrase from a past assistant message, plan, issue, or todo returns ranked hits with highlighted snippets in `< 50ms`.
  - Private sessions belonging to another user never appear in search results.
  - `Cmd+K` / `Ctrl+K` opens the palette, supports `ArrowUp`/`ArrowDown`/`Enter`/`Escape`, and navigates directly to the target session view.

---

### [ID: FEAT-004] Scoped Personal API Tokens (PATs), Outbound Webhooks, and `baguette` Remote-Control CLI

- **Category:** Feature
- **Severity / Impact:** HIGH
- **Effort:** M (1–4 hrs)
- **Target Files:** `server/lib/feathers-http-auth.js`, `server/routes/mcp.js`, `server/services/mcp-auth.js`, `server/services/feathers/index.js`, `server/services/feathers/public-services.js`, `bin/baguette.mjs`, `client/src/pages/Settings.jsx`
- **Problem / Opportunity:**
  1. Feathers HTTP/SSE auth (`server/lib/feathers-http-auth.js`) **only** accepts a signed `userId` browser cookie. `users.mcp_api_token_encrypted` is a single per-user token usable only at `POST /api/mcp` (and `findUserByMcpToken` decrypts every user's token in a linear scan on each request).
  2. `bin/baguette.mjs` (39 lines) only launches the server or runs migrations — there is **no** remote-control CLI (`baguette sessions list|new`, `baguette chat`, `baguette logs --follow`).
  3. `Settings.jsx` (`NotificationsSection`) supports only browser `Notification.permission` — there are **no** outbound webhooks for CI, Discord, Linear, n8n, or incident automation.
- **Proposed Solution:**
  1. Add migration creating `user_api_tokens` (`id`, `user_id`, `name`, `token_prefix`, `token_hash`, `scopes_json`, `last_used_at`, `expires_at`, `revoked_at`, `created_at`) and `outbound_webhooks` (`id`, `user_id`, `name`, `url`, `secret_encrypted`, `events_json`, `enabled`, `last_status`, `last_error`, `created_at`).
  2. Extend `createFeathersCookieAuth` (`feathers-http-auth.js`) and `routes/mcp.js` to accept `Authorization: Bearer bgt_...` tokens verified via indexed `token_prefix` lookup + `crypto.timingSafeEqual` SHA-256 hash check, respecting `isApprovedUser`, expiry, revocation, and token scopes (`sessions:read`, `sessions:write`, `mcp`, `loops:write`, `tasks:write`).
  3. Add Feathers services `api-tokens` and `outbound-webhooks` + `server/services/webhook-dispatcher.js` signing outgoing webhook POSTs with HMAC-SHA256 (`X-Baguette-Signature-256`), exponential retry, and timeout handling.
  4. Extend `bin/baguette.mjs` with CLI subcommands (`login`, `sessions list|new|show|stop|archive`, `chat <id> <msg>`, `logs <id> --follow`) using native Node 22 `fetch` + SSE and `~/.config/baguette/credentials.json` (`0600`).
- **Agent Dispatch Prompt:**
  > Implement scoped Personal API Tokens, Outbound Webhooks, and a remote-control CLI in Baguette.
  >
  > 1. Add a Knex migration creating `user_api_tokens` (indexed on `token_prefix` and `user_id`) and `outbound_webhooks` (indexed on `user_id`).
  > 2. Create Feathers services `server/services/feathers/api-tokens.service.js` and `server/services/feathers/outbound-webhooks.service.js` (registered in `feathers/index.js`, `public-services.js`, and `client/src/feathers.js`, returning `snake_case`, returning the plaintext token once on creation only).
  > 3. Update `server/lib/feathers-http-auth.js` and `server/routes/mcp.js` to authenticate `Authorization: Bearer bgt_...` tokens via SHA-256 hash lookup + `timingSafeEqual`, enforcing `isApprovedUser`, `expires_at`, `revoked_at`, and scope checks in Feathers hooks.
  > 4. Create `server/services/webhook-dispatcher.js` subscribing to `sessions`/`agents`/`tasks` events (e.g., `turn:complete`, `session:archived`, `push:complete`, `app:error`) with HMAC-SHA256 signing, request timeouts, non-blocking async retries, and a `test` custom method on `outbound-webhooks`.
  > 5. Add CLI subcommands (`login`, `sessions list|new|show|stop|archive`, `chat <id> <msg>`) via `bin/baguette.mjs` + `cli/`, and add API Tokens & Outbound Webhooks management UI under `Settings.jsx`.
  > 6. Add backend tests for PAT auth/scoping/revocation/expiry, webhook HMAC signing & retry, and CLI smoke tests. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - Scoped Bearer PAT authenticates Feathers REST, SSE, and `/api/mcp`; revoked, expired, or under-scoped tokens fail with `401`/`403`.
  - Outbound webhooks deliver valid HMAC-SHA256 signed JSON payloads on configured events without blocking request handlers.
  - `baguette sessions list` and `baguette sessions new` work against a running instance.

---

### [ID: UX-009] Harmonize Settings & Admin Layout with a Shared `<SettingsShell>`, Grouped Navigation, and Split Tab Modules

- **Category:** UI/UX
- **Severity / Impact:** MEDIUM
- **Effort:** M (1–4 hrs)
- **Target Files:** `client/src/pages/Settings.jsx:L577-L693`, `client/src/pages/Admin.jsx:L24-L35`, `client/src/pages/Admin.jsx:L149-L187`, `client/src/pages/settings/GlobalSettingsSections.jsx:L1-L1557`, `client/src/pages/Usage.jsx:L206`, `client/src/pages/ModelPricing.jsx:L54`, `client/src/pages/System.jsx:L47`
- **Problem / Opportunity:**
  1. **11 flat, ungrouped Settings tabs (`Settings.jsx:L577-L589`):** Tabs appear in an arbitrary order (`Agent`, `Repositories`, `Prompts`, `MCP`, `Slack`, `Telegram`, `Secrets`, `Notifications`, `Account`, `Skills`, `Plugins` — placing `Skills`/`Plugins` after `Account`). On mobile (`L625`), the horizontal scroll strip has no fade/overflow cue (unlike `SessionViewTabs.jsx:L62-L65`), hiding trailing tabs off-screen.
  2. **Duplicated layout shell & ambiguous Personal vs. Admin scope:** `Settings.jsx:L621-L645` and `Admin.jsx:L150-L174` duplicate the exact same sidebar-tab layout and share 4 identical tab labels (`Repositories`, `Secrets`, `Slack`, `Telegram`) without a clear scope badge or shared shell.
  3. **Redundant loading gates (`Settings.jsx:L653-L686`):** Repeats `{activeTab === '...' && settingsLoading && !error && <p>Loading…</p>}` 5 times and needlessly blocks `PromptsSettingsTab` on `settingsLoading` even though `PromptsSettingsTab.jsx:L30` ignores the `settings`/`onSave` props.
  4. **1,557-line `GlobalSettingsSections.jsx` monolith** bundles 6 unrelated tabs (`SecretsTab`, `AllRepositoriesSection`, `UsersTab`, `SkillsTab`, `PluginsTab`, `SlackTab`) into a single file, while top-level page max-widths diverge (`max-w-5xl` on Settings/Admin vs `max-w-6xl` on Usage/ModelPricing/System).
- **Proposed Solution:**
  1. Create a shared `client/src/components/settings/SettingsShell.jsx` supporting grouped sidebar sections, a clear header scope pill (`Personal` vs `Instance Admin`), mobile horizontal overflow fade cues, and unified page container width.
  2. Group the 11 Settings tabs into 3 intuitive sections while preserving every existing `?tab=` query param: **Agents & Workspace** (`Agent`, `Prompts`, `Skills`, `Plugins`, `MCP`), **Code & Integrations** (`Repositories`, `Slack`, `Telegram`, `Secrets`), **Account** (`Account`, `Notifications`).
  3. Split `GlobalSettingsSections.jsx` into 6 dedicated tab files under `client/src/pages/settings/` and consolidate the 5 repeated `settingsLoading` checks in `Settings.jsx` into one `TAB_REQUIRES_SETTINGS` check (excluding `prompts`).
- **Agent Dispatch Prompt:**
  > Harmonize Settings and Admin layouts and split `client/src/pages/settings/GlobalSettingsSections.jsx`.
  >
  > 1. Split `GlobalSettingsSections.jsx` into focused modules under `client/src/pages/settings/`: `SecretsTab.jsx`, `AllRepositoriesSection.jsx`, `UsersTab.jsx`, `SkillsTab.jsx`, `PluginsTab.jsx`, and `SlackTab.jsx`, updating imports in `Settings.jsx` and `Admin.jsx` and removing `GlobalSettingsSections.jsx`.
  > 2. Create `client/src/components/settings/SettingsShell.jsx` encapsulating the responsive sidebar/mobile-strip layout, optional section group headings, subtle mobile horizontal overflow fade indicator, `aria-current="page"`, and scope badge (`Personal` / `Instance Admin`).
  > 3. Adopt `<SettingsShell>` in `client/src/pages/Settings.jsx` (grouping the 11 tabs into **Agents & Workspace**, **Code & Integrations**, and **Account** while keeping all existing `?tab=` values working) and `client/src/pages/Admin.jsx`.
  > 4. Replace the 5 repeated `settingsLoading` checks in `Settings.jsx:L653-L686` with a single `SETTINGS_DEPENDENT_TABS` guard (excluding `prompts`, and remove unused `settings`/`onSave` props passed to `PromptsSettingsTab`).
  > 5. Run `npm run fix`, `npm run lint:ci`, `npm run build`, and `npm test`.
- **Verification Criteria:**
  - All existing `/settings?tab=*` and `/admin?tab=*` deep links continue to open the exact right tab.
  - `GlobalSettingsSections.jsx` is retired into 6 cohesive per-tab modules.
  - Mobile tab bar indicates horizontal overflow clearly.

---

### [ID: FEAT-006] Multi-Agent Observability: Isolated Subagent Worktree Diffs, Per-Agent Cost Table, and Orchestration Timeline

- **Category:** Feature
- **Severity / Impact:** MEDIUM
- **Effort:** M (1–4 hrs)
- **Target Files:** `server/services/feathers/sessions.service.js:L1170-L1243`, `server/services/feathers/sessions.service.js:L1260-L1320`, `client/src/pages/session/DiffView.jsx`, `client/src/pages/session/DetailsView.jsx:L612-L654`, `client/src/components/SessionAgentTree.jsx`
- **Problem / Opportunity:**
  Baguette supports isolated subagent worktrees (`agents.worktree_path`, `agents.local_branch`), cross-session watches (`agent_observers`, `agents.listActiveWatches`), and per-agent cost rows (`usage.agent_id`). However:
  1. `sessions.diff()` and `sessions.changedFiles()` (`sessions.service.js:L1170-L1243`) are hardcoded to `session.session_path`, so users **cannot inspect an isolated subagent's diff in `DiffView.jsx`** before merging or before archive deletes its throwaway branch.
  2. `DetailsView.jsx:L612-L654` aggregates usage only by `(agent_type, model, agent_sdk)` and ignores `by_agent`, hiding which specific subagent or secondary builder drove session cost or had poor prompt-cache hit rates.
  3. There is no timeline view showing parallel subagent run spans and active `agent_observers` wake-up links.
- **Proposed Solution:**
  1. Extend `sessions.diff` and `sessions.changedFiles` with an optional `agent_id` parameter that resolves an isolated subagent's `worktree_path` (verifying `agent.session_id === session.id`) and diffs against the parent session HEAD / base branch.
  2. Enrich `sessions.sessionUsage`'s `by_agent` array with `agent_name`, `agent_type`, `model`, `turn_count`, `input_tokens`, `output_tokens`, `cache_read_tokens`, and `cost_usd`.
  3. Add a Worktree/Agent selector dropdown to `DiffView.jsx` when isolated subagents exist (showing `local_branch` and a one-click "Ask primary builder to merge" button) and add a "By Agent" cost & cache-hit table to `DetailsView.jsx` plus a compact parallel run timeline panel.
- **Agent Dispatch Prompt:**
  > Add isolated subagent worktree diffing and per-agent cost/cache-hit attribution in `sessions.service.js`, `DiffView.jsx`, and `DetailsView.jsx`.
  >
  > 1. Update `sessions.service.js` `diff` and `changedFiles` to accept an optional `agent_id`. When provided, verify the agent belongs to the target `session.id` (rejecting cross-session IDs with `NotFound`) and, if `agent.worktree_path` exists, run git diff/changed-files against that isolated worktree relative to its merge-base with the session's `local_branch` (or `base_branch`).
  > 2. Enrich `sessions.service.js:sessionUsage` `by_agent` rows (`snake_case`) by joining `agents` to include `name`, `ref`, `agent_type`, `model`, `turn_count`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, and `cost_usd`.
  > 3. In `client/src/pages/session/DiffView.jsx`, render an Agent/Worktree switcher whenever the session has agents with isolated `worktree_path`s, updating the `useSessionDiff` / `useSessionChangedFiles` queries with `agent_id`.
  > 4. In `client/src/pages/session/DetailsView.jsx`, add a "By Agent" breakdown toggle/table inside the Usage card displaying per-agent turns, cache-hit %, and USD cost.
  > 5. Add backend tests for `sessions.diff({ id, agent_id })` (valid isolated subagent, cross-session rejection) and enriched `sessionUsage.by_agent`. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - Selecting an isolated subagent in `DiffView.jsx` renders only that subagent's branch/working-tree delta.
  - Passing an `agent_id` from a different session returns `404 NotFound`.
  - `DetailsView.jsx` accurately displays per-agent cost, turn count, and cache-hit percentage.

---

### [ID: FEAT-008] Reusable Parameterized Session Templates (`{{vars}}`) & One-Click Session Forking

- **Category:** Feature
- **Severity / Impact:** MEDIUM
- **Effort:** S (< 1 hr)
- **Target Files:** `server/services/feathers/sessions.service.js`, `server/services/feathers/index.js`, `server/services/feathers/public-services.js`, `client/src/components/BuilderForm.jsx`, `client/src/pages/session/DetailsView.jsx`, `client/src/pages/session/SessionWorkspaceHeader.jsx`
- **Problem / Opportunity:**
  `.baguette.yaml` `recipes` only paste prompts into an already-open session, `skills` are agent-side instructions, and `loops` require a recurring schedule. Users cannot save reusable **one-shot session blueprints** (repo/global, base branch, SDK/config/model, MCP servers, skills, auto-push, and parameterized prompt like `"Investigate issue {{issue_url}} and add a regression test"`), nor can they **fork** an existing session into a sibling worktree from its current `local_branch` commit to run parallel A/B experiments (e.g., comparing Claude vs. Codex on the same starting commit).
- **Proposed Solution:**
  1. Add migration creating `session_templates` (`id`, `user_id`, `name`, `description`, `is_shared`, `is_global`, `repo_full_name`, `base_branch`, `agent_sdk`, `agent_config_id`, `model`, `model_params`, `mcp_servers`, `auto_load_skills`, `auto_push`, `prompt_template`, `created_at`, `updated_at`) + Feathers service `session-templates` (sharing via `shared-access.js`, plus merging optional repo-defined `templates:` entries from `.baguette.yaml`).
  2. Add a `fork` custom method on `sessions.service.js` (`{ id, agent_config_id?, model?, from_branch?: 'local' | 'base', initial_prompt? }`) that creates a new session branched from the source session's current `local_branch` commit (without mutating the source worktree) and copies `mcp_servers`, `auto_load_skills`, and `plugins`.
  3. Add a Template picker (auto-rendering `{{variable}}` text inputs) and "Save as template" button in `BuilderForm.jsx`, plus a **"Fork session"** modal in `DetailsView.jsx` / `SessionWorkspaceHeader.jsx`.
- **Agent Dispatch Prompt:**
  > Implement parameterized Session Templates and One-Click Session Forking.
  >
  > 1. Add a Knex migration creating `session_templates` and register `server/services/feathers/session-templates.service.js` (`feathers/index.js`, `public-services.js`, `client/src/feathers.js`) with `requireUser`, `scopeByOwnerOrShared` (from `shared-access.js`), and `requireOwnRecord` for writes.
  > 2. Add a `fork` custom method on `sessions.service.js` (`resolveSessionFromData`) that creates a new session owned by `params.user`, branching a fresh worktree from the source session's `local_branch` HEAD (or `base_branch` if requested) while leaving the source branch/worktree completely untouched, copying `mcp_servers`, `auto_load_skills`, and `plugins`, and allowing optional `agent_config_id`/`model`/`initial_prompt` overrides.
  > 3. Create a shared `extractTemplateVariables(template)` / `renderTemplate(template, values)` helper in `shared/session-templates.js`.
  > 4. Add a Template selector (with dynamic `{{var}}` inputs and "Save as template" modal) to `BuilderForm.jsx`, and a "Fork session" action + modal in `DetailsView.jsx` (using `<Modal>` and `toastError`).
  > 5. Add backend tests for template CRUD/sharing, variable substitution, and `sessions.fork` creating an isolated branch at source HEAD without mutating the source session. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - Selecting a template with `{{issue_id}}` in `BuilderForm` renders an `issue_id` input and substitutes it into the submitted prompt.
  - Forking a session creates a brand-new worktree at the source session's HEAD commit with optional model/SDK override and leaves the original session unmodified.

---

### [ID: FEAT-009] Lightweight Interactive Worktree Web Terminal (PTY) per Session

- **Category:** Feature
- **Severity / Impact:** MEDIUM
- **Effort:** M (1–4 hrs)
- **Target Files:** `package.json`, `server/index.js:L181`, `server/services/feathers/sessions.service.js`, `client/src/pages/session/sessionViews.js`, `client/src/pages/Session.jsx`
- **Problem / Opportunity:**
  Baguette's core value proposition is developing from any device (including phones and tablets), yet today users without a heavy `code-server` install have **no** interactive shell in a session's worktree (for `psql`, Node/Rails REPLs, `git rebase -i`, or ad-hoc inspection) — `tasks.service.js` only spawns non-interactive read-only commands. `server/index.js:L181` already handles HTTP WebSocket `upgrade`, and `sessions.service.js` already computes the exact sanitized session environment (`getTaskEnv`).
- **Proposed Solution:**
  1. Add optional `node-pty` (server, dynamically imported so hosts without native build tools degrade gracefully) and lazy-loaded `@xterm/xterm` + `@xterm/addon-fit` (client).
  2. Create `server/services/terminal-manager.js` managing PTY sessions with: strict auth (signed session cookie / PAT + approved user + session ownership), `cwd` set to the session worktree (or optional isolated subagent worktree), sanitized env from `sessions.getTaskEnv` (never exposing `SERVER_ONLY_ENV_KEYS`), per-session concurrency cap (e.g., 3), idle TTL reaping, and automatic teardown on `sessions.archive()` and server `shutdown()`.
  3. Dispatch `/ws/sessions/:id/terminal` in `server/index.js:L181` before `devProxy.handleUpgrade`.
  4. Add a lazy-loaded `Terminal` view (`client/src/pages/session/TerminalView.jsx`) to `sessionViews.js` & `Session.jsx` with a compact mobile touch-key bar (`Ctrl-C`, `Tab`, `Esc`, `↑`, `↓`).
- **Agent Dispatch Prompt:**
  > Add an optional interactive worktree web terminal (PTY) tab for repo sessions.
  >
  > 1. Add `node-pty` as an optional dependency and `@xterm/xterm` + `@xterm/addon-fit` as client dependencies. Ensure server startup never crashes if `node-pty` cannot load (expose `terminal_available: boolean` via system info so the UI hides the tab cleanly when unavailable).
  > 2. Create `server/services/terminal-manager.js` to handle WebSocket upgrades at `/ws/sessions/:id/terminal`: authenticate the signed `userId` cookie (or Bearer token), verify `isApprovedUser(user)` and `session.user_id === user.id` (rejecting non-owners, unapproved users, archived, and global sessions with `401`/`403`/`404`), spawn `$SHELL` in `session.session_path` with `sessions.getTaskEnv` (stripped of `SERVER_ONLY_ENV_KEYS`), support JSON resize frames (`{ type: 'resize', cols, rows }`), cap concurrent PTYs per session (max 3), auto-reap idle PTYs, and kill all session PTYs on `sessions.archive()` and process shutdown.
  > 3. Wire `/ws/sessions/:id/terminal` in `server/index.js` `server.on('upgrade', ...)` before `devProxy.handleUpgrade`.
  > 4. Create lazy-loaded `client/src/pages/session/TerminalView.jsx` integrated into `sessionViews.js` and `Session.jsx`, themed to match `client/src/index.css` (`ansi-log` dark well) with a mobile quick-keys bar (`Ctrl-C`, `Tab`, `Esc`, arrows).
  > 5. Add integration tests verifying WebSocket auth rejection (anonymous, revoked, non-owner, global session), env stripping, resize handling, and cleanup on `sessions.archive()`. Run `npm run fix` and `npm test`.
- **Verification Criteria:**
  - Unauthenticated, revoked, or non-owner WebSocket upgrade attempts to `/ws/sessions/:id/terminal` are rejected and never spawn a PTY.
  - Owner receives an interactive shell in `session.session_path` with session env vars and zero `SERVER_ONLY_ENV_KEYS`.
  - Archiving the session or shutting down the server cleanly terminates active PTY child processes.

---

## Appendix A — Shipped on this branch (33)

Collapsed from the original audit. Implementation landed on this branch (or via merged PR #891); treat these IDs as **done** unless a regression appears.

| ID           | Original sev | Effort | What shipped                                                                                |
| ------------ | ------------ | ------ | ------------------------------------------------------------------------------------------- |
| **FEAT-001** | HIGH         | M      | HMAC GitHub webhooks + per-repo PR automation (subsequently removed in PR #891).            |
| **FEAT-003** | HIGH         | M      | SDK-agnostic USD spend budgets (`129`), pre-turn gate, SSE alerts, `Usage` drilldown.       |
| **FEAT-007** | MEDIUM       | S      | `/system` storage breakdown, orphan worktree prune, daily retention (`128`).                |
| **REF-001**  | CRITICAL     | M      | Batch `mergeSessionAgentFields`, hot indexes, config/SSE caches, async statfs.              |
| **REF-002**  | HIGH         | L      | Split `SessionsService` into cohesive domain modules under `server/services/sessions/`.     |
| **REF-003**  | HIGH         | L      | Split `github.js` into `server/services/git/` and `server/services/github/`.                |
| **REF-004**  | HIGH         | M      | Deduplicated Slack/Telegram approvals & ask-user with `resolveOnce` concurrency lock.       |
| **REF-005**  | HIGH         | S      | Shared `requireOwnRecord` / `createRequireOwnSessionForWrite`; fixed `setPrimary`.          |
| **REF-006**  | HIGH         | L      | Completed TanStack Query + `sseCacheBridge` migration across client hooks.                  |
| **REF-007**  | HIGH         | L      | Split `Session.jsx`, `BuilderForm.jsx`, `ChatView.jsx`, and `agents.service.js`.            |
| **REF-008**  | MEDIUM       | M      | Canonical npm `package-lock.json` (pnpm only in `.baguette.yaml`); pinned deps + overrides. |
| **REF-009**  | MEDIUM       | M      | Enforced SDK plugin registry hooks and Feathers-only DB writes.                             |
| **REF-010**  | MEDIUM       | S      | Deleted `/api/repos/:repo/prs`, migrated settings to `system` service, `snake_case`.        |
| **REF-011**  | LOW          | S      | Added `migration-prefixes.test.js` (`> 120`) and `'no-nested-ternary': 'error'`.            |
| **SEC-001**  | CRITICAL     | M      | Strip proxy cookies upstream, separate HKDF keys, bind tokens to hostname.                  |
| **SEC-002**  | CRITICAL     | S      | Fix Telegram/Loops `isApprovedUser` bypass; pin Telegram `from.id`.                         |
| **SEC-003**  | CRITICAL     | S      | GitHub OAuth `state` CSRF + transactional first-user owner claim.                           |
| **SEC-004**  | HIGH         | M      | Secure cookies, HKDF session keys, server-side revocable `user_sessions`.                   |
| **SEC-005**  | HIGH         | S      | Rate-limit passkey/invite verify; single-use WebAuthn challenges.                           |
| **SEC-006**  | HIGH         | M      | Origin / Sec-Fetch-Site CSRF; Slack-link double-submit nonce.                               |
| **SEC-007**  | MEDIUM       | M      | Encrypt `secrets.value`; mask leaks; complete `SERVER_ONLY_ENV_KEYS`.                       |
| **SEC-008**  | MEDIUM       | M      | Block privileged Docker YAML by default; confine plugin `copyDir`.                          |
| **SEC-009**  | MEDIUM       | S      | `only(...)` on sessions; worktree `rm -rf` confinement; MCP credential strip.               |
| **UX-001**   | CRITICAL     | S      | Root, route, and session-panel React Error Boundaries.                                      |
| **UX-002**   | HIGH         | S      | Accessible `<Modal>`: dialog role, focus trap, Escape, labelled close.                      |
| **UX-003**   | HIGH         | M      | WCAG contrast / light-theme `text-on-brand` / GitHub login buttons.                         |
| **UX-004**   | HIGH         | S      | Retryable load-error banners instead of permanent `Loading…` traps.                         |
| **UX-005**   | MEDIUM       | S      | Catch-all 404; consolidate duplicate session routes.                                        |
| **UX-006**   | MEDIUM       | M      | Keyboard a11y for cards, collapsibles, tooltips, account menu.                              |
| **UX-007**   | MEDIUM       | M      | Unified `<Modal>` shells + `<ConfirmModal>` replacing 17 duplicated confirm dialogs.        |
| **UX-008**   | MEDIUM       | S      | `<Field>` labels, orphan `<label>` pairs, icon-button names, tablist ARIA, scrim fix.       |
| **UX-010**   | MEDIUM       | M      | Collapsible `BuilderForm` Advanced options with override summary pills + `RefreshCw`.       |
| **UX-011**   | MEDIUM       | M      | `<Spinner>` / `<LoadingState>`, `<Alert variant="danger">`, `<TextInput>`, UI utils.        |

**Security (SEC-001–009):** proxy cookie isolation & hostname-bound tokens; Telegram/Loops approved-user + `from.id` pinning; GitHub OAuth `state` + first-user transaction; Secure/HKDF cookies + revocable `user_sessions`; passkey/invite rate limits + single-use WebAuthn; Origin CSRF; secrets-at-rest + env stripping; Docker/plugin confinement; sessions `only(...)` + worktree path guard.

**Refactoring (REF-001–011):** query/index/cache perf; `SessionsService`, `github.js`, `Session`/`BuilderForm`/`ChatView`/`agents.service` splits; Slack/Telegram approval dedup + `resolveOnce`; shared `requireOwnRecord`; TanStack Query + `sseCacheBridge`; npm lockfile (pnpm for Baguette sessions); SDK plugin registry + Feathers DB boundaries; `system` Feathers service + `snake_case`; migration prefix guard + ESLint `no-nested-ternary`.

**UI/UX (UX-001–008, UX-010, UX-011):** ErrorBoundaries + 404/routing; accessible `<Modal>` + `<ConfirmModal>`; contrast/`text-on-brand`; retryable load errors; keyboard & form-label/tablist ARIA; collapsible `BuilderForm` Advanced options + `RefreshCw`; standardized `<Spinner>`/`<LoadingState>`/`<Alert variant="danger">`/`<TextInput>`.

_*Features (FEAT-001*, FEAT-003, FEAT-007):_* GitHub webhooks (later dropped in #891); SDK-agnostic USD spend budgets with pre-turn gates, SSE alerts & `Usage` drilldowns; `/system` storage breakdown, orphan worktree cleanup & automated retention.

## Appendix B — Original pillar index

Stable IDs only. Use this if you still think in the original four pillars.

| Pillar         | Shipped                       | Remaining                                                  |
| -------------- | ----------------------------- | ---------------------------------------------------------- |
| 1. Security    | SEC-001–009                   | —                                                          |
| 2. Refactoring | REF-001–011                   | —                                                          |
| 3. UI/UX       | UX-001–008, UX-010, UX-011    | UX-009                                                     |
| 4. Features    | FEAT-001*, FEAT-003, FEAT-007 | FEAT-002, FEAT-004, FEAT-005, FEAT-006, FEAT-008, FEAT-009 |
