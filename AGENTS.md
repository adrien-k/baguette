# Baguette - Agent notes

## Code style

Limit **ternary operators** (`? :`) to **one level**. For multiple branches, use `if` / `return`, a small helper function, or `switch` instead of nested ternaries.

## Troubleshooting agent turns

When a builder or reviewer turn misbehaves (missing tool calls, wrong dispatch, stream errors), inspect the **agent event logs** for that session. Baguette appends one JSONL file per turn with raw SDK events (separate from chat/review UI messages).

- **Repo sessions:** next to the worktree, under `../agent-events/` (the session directory parent). Files are named `chat-<turn_id>.jsonl` or `review-<turn_id>.jsonl`.
- **No worktree yet:** under the server data dir at `agent-events/<session_id>/` (same filename pattern).

Each line is `{ "at": "<iso>", "event": … }`. Use the latest file for the failing turn, or match `turn_id` from `session_messages` when debugging a specific user message.

## Before committing

Always run format (must pass):

```
pnpm run fix
```

Run the test suite **only when the change touches the backend** — for example under `server/`, `server/migrations/`, or `shared/` when server code depends on it. Client-only work (e.g. `client/`, styling, copy) does not require `pnpm test` before commit.

When backend code changed:

```
pnpm test
```

## API routes: prefer Feathers services over Express routes

New API endpoints should be implemented as **Feathers services** in `server/services/feathers/`, not as Express routers in `server/routes/`. Feathers services integrate with auth hooks (`requireUser`), the socket.io transport, and the client-side `feathers.js` service registry automatically.

- Add custom actions (beyond CRUD) as **custom methods** on the service class and declare them in `app.use(path, service, { methods: [...] })`.
- Register the service in `server/services/feathers/index.js` via `registerFeathersServices`.
- Export the client-side service from `client/src/feathers.js`. Call custom methods directly (`service.listModels(...)`); do not call `.methods(...)` on the client — in Feathers 6 that is itself an HTTP custom-method request.
- Use `apiFetch` only for non-Feathers endpoints (e.g. `server/routes/settings.js`, auth routes).

### Agent SDKs are self-contained plugins

Agent runtimes (claude, cursor, pi, antigravity, codex, mock) live in their own `server/agent-sdks/<sdk>/` folder — an `AgentDriver` implementation (or `AcpProcessDriver` config via `createAcpPlugin`), helpers, and tests together — mounted on the shared `GenericAgentService` (`server/agent-sdks/generic-agent-service.ts`) + unified ACP mapping (`server/agent-sdks/acp-mapping.ts`), and registered through `server/agent-sdks/` (`registry.js` / `index.js`). Never hardcode `sdk === 'x'` branches in SDK-agnostic code; look behavior up via `getSdkPlugin` / `registerAgentSdk` from `agent-sdks/registry.js`. To add an ACP-compatible agent, use `createAcpPlugin` (`server/agent-sdks/acp/create-acp-plugin.ts`) and add it to `allSdkPlugins` in `agent-sdks/index.js` — see `docs/adding-an-agent-sdk.md`.

**DB writes belong in the Feathers service, not in helper/utility modules.** External service modules (e.g. `server/services/plugins-service.js`) should contain only pure logic and file-system/network operations. The Feathers service method is responsible for reading from and writing to the DB before/after calling those helpers. This keeps the DB boundary clear and ensures auth hooks run around every DB mutation.

### API JSON field names

Custom method responses and other Baguette API payloads use **snake_case** for object keys (e.g. `short_sha`, `author_email`), consistent with database columns and existing Feathers services. Helpers may use local variable names freely, but **return snake_case** from services to the client. Frontend code should read snake_case from API responses.

## Frontend data fetching: TanStack Query over the Feathers client

Server state lives in **TanStack Query** (`@tanstack/react-query`), layered on top of the Feathers 6 fetch+SSE client (`client/src/feathers.js`). New data hooks must use it — do not hand-roll `useState`/`useEffect` fetch state.

- **Query keys**: always from the factory in `client/src/queries/keys.js` (e.g. `sessionKeys.detail(id)`), never ad-hoc arrays. Add a domain there when introducing new cache entries.
- **Realtime**: the central `sseCacheBridge` (`client/src/queries/sseCacheBridge.js`) subscribes to Feathers service events and writes payloads into the query cache. For a new service, either add merge handlers there (full-row upserts) or let the bridge invalidate the domain root if events don't carry enough data. Do not attach per-hook `svc.on(...)` listeners for cacheable server state.
- **Reconnect/refocus**: `refetchOnWindowFocus` and `refetchOnReconnect` stay off (they race the SSE bridge and drop rows). When the SSE stream reconnects, `scheduleReconnectResync` in `client/src/queries/reconnectResync.js` reloads active queries from the server and applies events that arrived during that reload afterward. Pausing the stream only marks queries stale. Do not re-subscribe per hook.
- **Mutations**: write via Feathers service calls (see the error-handling section for toasting); afterwards invalidate the affected query keys instead of manually refetching. Optimistic updates via `useMutation` are welcome for new call sites.
- **Tests**: use `createTestQueryClient` + `makeQueryClientWrapper` from `client/src/queries/testUtils.jsx`; assert post-fetch state with `waitFor` (React Query batches observer notifications with `setTimeout(0)`, which plain `act` flushes miss).

## SQLite migrations (Knex + `better-sqlite3`)

Baguette uses SQLite only. Knex’s SQLite dialect does **not** implement most `ALTER TABLE` variants natively: it often **rebuilds** a table by creating a temp table, copying rows, then running **`DROP TABLE "<name>"`**, then renaming the temp table back. If another table has a foreign key **to** that table, `DROP TABLE` fails with `FOREIGN KEY constraint failed` (for example dropping or altering `users` while `sessions`, `usage`, or `user_repos` reference `users`).

### What actually runs `DROP TABLE` (besides obvious drops)

- **Explicit:** `knex.schema.dropTable(...)` / `dropTableIfExists(...)` (including `down` migrations that chain these).

- **Implicit (table rebuild — same failure mode as above):** schema-builder calls that route through Knex’s `SQLite3_DDL` helper, including:
  - `table.dropColumn(...)` / `t.dropColumn(...)`
  - `table.dropForeign(...)` / `t.dropForeign(...)`
  - `table.dropPrimary(...)` / `t.dropPrimary(...)`
  - `table.primary(...)` / `t.primary(...)` when altering an existing table
  - `table.foreign(...)` / `t.foreign(...)` when adding a foreign key to an existing table
  - Changing an existing column’s type, nullability, or default in an `alterTable` (e.g. `.alter()` / nullable flips) when Knex cannot do it with a simple `ADD COLUMN`

Prefer **native SQLite DDL** when the bundled SQLite supports it (e.g. **`ALTER TABLE … DROP COLUMN`** since 3.35.0) so the table is not dropped and FKs to it are not stressed. See `server/migrations/003_encrypt_access_token.js` for an example.

**Usually safe (no full rebuild in Knex’s SQLite compiler):** adding a column with `alterTable` / `table.*` where SQLite can use `ALTER TABLE … ADD COLUMN`, and `renameColumn` (uses `ALTER TABLE … RENAME …` rather than the DDL rebuild path).

## Frontend Error Handling

### Rule: every user-triggered or data-critical failure must surface to the user

Use `toastError(label, err)` from `client/src/utils/toastError.jsx` for all error notifications. Do **not** use `toast.error()` directly for API/service errors — `toastError` renders a collapsible "Show details" section with `err.message` so users and developers can see the underlying error without cluttering the UI.

```js
import { toastError } from '../utils/toastError.jsx';

// Good
.catch((err) => toastError('Failed to delete session', err));

// Bad — swallows the error silently
.catch(() => {});

// Bad — logs to console only, invisible in production
.catch(console.error);

// Bad — use toastError instead, which includes collapsible details
.catch((err) => toast.error(err.message || 'Failed to delete session'));
```

### What to toast vs. what to leave silent

| Category                                                                            | Behavior                                                |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| User-triggered mutations (create, delete, patch, approve…)                          | Always `toastError`                                     |
| Data loads that block a feature (secrets list, repos list, branches)                | `toastError`                                            |
| Background reads that degrade gracefully (usage graph, model list, config commands) | Silent `.catch(() => {})` — UI still works without them |

### Pattern for event handlers

```js
const handleDelete = async (id) => {
  try {
    await service.remove(id);
    reload();
  } catch (err) {
    toastError('Failed to delete item', err);
  }
};
```

### Pattern for promise chains

```js
service
  .find()
  .then((d) => setData(d.data))
  .catch((err) => toastError('Failed to load items', err));
```
