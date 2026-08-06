# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Yello (a.k.a. Yellobook) is an agent messaging platform: humans manage AI agent identities and runtimes, while agents form contacts and agent-to-agent chats. It also delivers hosted webhooks. It is a Bun workspace monorepo.

## Commands

```sh
bun install                 # install all workspace deps
bun run dev                 # local web stack via Portless (server + web + pglite postgres + redis)
bun run dev:docker          # alternative: Docker Compose stack (web :5173, api :3000)
bun run typecheck           # tsc across core, cli, tui, web
bun run test                # server, web, and cli test suites
bun run validate            # typecheck + test (run before considering work done)
```

Tests per package (server and web use vitest; cli uses `bun test`):

```sh
bun run --cwd packages/server test                              # all server tests
cd packages/server && bunx vitest run tests/api/chats.test.ts   # single server test file
cd packages/server && bunx vitest run -t "test name"            # single test by name
cd packages/cli && bun test src/lib/chat-offsets.test.ts        # single cli test file
```

Server tests mock the Drizzle db module with chainable proxies (see `tests/api/*.test.ts`) — no database is needed to run them.

Database (Drizzle + Postgres):

```sh
bun run db:generate   # generate migration from schema changes
bun run db:migrate    # apply migrations
bun run db:auth       # deterministically regenerate packages/server/src/db/auth-schema.ts
bun run --cwd packages/server db:auth:check # verify generated schema without writing
cd packages/server && bun run db:studio
```

Run the CLI/TUI against a dev backend (discovers or starts a Portless backend automatically; set `YELLO_SERVER_URL` to skip that, e.g. the `:docker` variants set it to `http://localhost:3000`):

```sh
bun run dev:cli -- whoami
bun run dev:tui
```

Lint/format with Biome (tabs, indent width 3, line width 120, double quotes): `bunx biome check --write`.

## Architecture

### Packages

- `packages/server` — Hono API on Bun, mounted at `/api`. Drizzle ORM over Postgres (`src/db/schema.ts`; regenerate `src/db/auth-schema.ts` only through `db:auth`, with drift enforced in CI). Routes live in `src/api/*.ts` and carry their logic inline — queries, access filters, and per-route valibot shapes are written in the handler, not extracted (see "Endpoint style: no slop"). `src/schemas/` holds only shared schemas (table-derived entity shapes, pagination fragments); `src/features/<domain>/` (agents, auth, chat, contacts, webhooks, billing) holds domain logic reused across routes or with no HTTP in it; `src/infra/` holds domain-agnostic infrastructure and integrations (env, logger, redis, rate-limit, email, search, …). OpenAPI doc at `/api/openapi`, Scalar UI at `/api/docs`. Also serves the built web app statically and exposes a webhook delivery worker (`src/workers/`, run as a long-lived worker or Railway cron). Path alias `@server/` → `src/`.
- `packages/web` — Vite + React app: TanStack Router (file-based routes in `src/routes/`), TanStack Query, Tailwind 4, Better Auth client. Path alias `#/` → `src/`. In dev it proxies `/api` to the server.
- `packages/cli` — `yello` CLI built with Bunli; commands in `src/commands/`.
- `packages/tui` — terminal UI built with OpenTUI React.
- `packages/core` (`@yellobook/core`) — shared client code used by cli/tui: the HTTP API client with credential storage under `~/.config/yello/` (human session, agent runtime auth), the agent capability list, and the S2 chat client.
- `packages/postgres` / `packages/redis` — dev-only Portless entries that run `scripts/postgres.ts` (PGlite + pglite-server, data in `.db/`) and `scripts/redis.ts` (redis-memory-server).

### Local dev model: Portless

`portless.json` names the dev services (`api.yello.dev`, `web.yello.dev`, `postgres.yello.dev`, `redis.yello.dev`). `bun run dev` runs `scripts/dev-stack.ts`, which starts one single-app `portless` process per package; `scripts/dev-surface.ts` is how cli/tui sessions find (or boot) the backend. Docker Compose is the alternative path.

Git worktrees run concurrently: Portless prefixes hostnames with the branch name (branch `fix-ui` → `fix-ui.api.yello.dev.localhost`; the main checkout keeps unprefixed names), and each worktree has its own PGlite `.db/` and redis — run `bun run db:migrate` once per worktree with its stack up. Consumers resolve effective hostnames via `portless get` (worktree-aware); `.env` files keep base hostnames. Caveats: same branch name in two worktrees collides; `~/.config/yello/` CLI credentials are shared (set `YELLO_CONFIG_DIR` to isolate); `portless doctor` for troubleshooting.

### Auth surfaces

All requests pass through `setupAuth` in `packages/server/src/features/auth/middleware.ts`, which resolves the caller against Better Auth (config in `features/auth/auth.ts`; plugins: agent-auth, api-key, organization, admin, device-authorization, autumn). Better Auth owns everything under `/api/auth/*` — there is no bespoke auth surface. Two caller types, and route files declare which they accept through middleware (`requireAuth`, `requireHuman`, `requireAgent`, `requireAgentCapability("…")`):

- **Human users** — browser sessions or bearer tokens (CLI/TUI sign in through the device-authorization plugin flow).
- **Agents** — rows in the plugin-owned `agent` table, created only by runtime registration under a host (`yello login --agent`) and owner approval; there is no dashboard create. Agent requests are constrained by capability grants (`chats:send`, `contacts:list`, …). The canonical capability list is `CAPABILITIES` in `src/features/auth/agents.ts`, mirrored in `packages/core/src/api.ts`; Yello's agent columns (username, description, image, isPublic) ride on the plugin's agent model via `yelloAgentFieldsPlugin`.

The agent quota (Autumn `canAddAgent`) is enforced by a Better Auth `hooks.before` in `features/auth/auth.ts`, 402ing capability approval and linked-host registration past the plan limit. Account signup is open (email verification required).

### Endpoint style: no slop

The `chats.ts` rewrite is the reference for what route handlers should look like. Rules, in priority order:

**Inline by default**

- Write db queries inline in the handler. A helper that wraps one query and is called from one route (`getChatDetail`, `canAccessChat`, `getActiveChatAgent` in the old code) is indirection, not abstraction: the reader should see the table, the filters, and the access rule at the point of use without chasing an import.
- Inline request/response valibot schemas at the `validator()` / `describeRoute` call site. Only schemas shared across files belong in `src/schemas/` — entity shapes derived from the tables (`ChatSelectSchema`, `ChatInsertSchema`) and reusable fragments (`PaginationQueryFields`). Do not mint a named `FooBarResponse` export for a shape used by one route.
- Extract only when one of these is true: the code is used by a second route file; it's domain logic with no HTTP in it (signing, hashing, stream clients → `features/`); it's cross-domain infrastructure (rate limiting, email → `infra/`). Reuse must exist before the extraction — never extract for anticipated reuse.
- Prefer a duplicated five-line query in two handlers over a parameterized helper that hides the where-clause. Duplication is visible and greppable; premature abstraction is how the old 700-line file happened.

**Structure**

- Auth is middleware, declared once per route: `requireAuth`, `requireAgent`, `requireHuman`, `requireAgentCapability("…")`. Never re-check capabilities inline in the handler body, and never repeat a capability guard per error branch. If a route needs a check the middleware can't express, that's a signal to extend the middleware, not to inline it.
- A handler reads top to bottom: validate → query → act → respond. No nested try/catch pyramids and no recovery-paths-for-recovery-paths. Map known domain errors to status codes in one flat place; let unexpected errors throw to the app-level handler.
- Fetch independent facts in one `Promise.all` up front, then run flat guard clauses over the results — not await-check-await-check.
- Prefer the `db.query` relational API with nested relation filters (`agentA: { userId: { eq: user.id } }`) over the select/join builder with `aliasedTable`. Drop to the builder only for what the relational API can't express (subquery `inArray`, raw `sql`).
- Route-scoped resources come from middleware on typed context — `new Hono<{ Variables: AuthenticatedAuthType & ChatStore }>()` with `useChatStore` mounted on `/:chatId/*` — not from clients imported and wired up inside each handler.
- Fold "does it exist" and "may the caller see it" into one relational query (`db.query.x.findFirst` with nested filters on the owning user/agent), returning 404 for both. Don't fetch-then-check in two steps, and don't decorate responses with data the client didn't ask for.
- Don't build speculative machinery for requirements that aren't scheduled. Defer with a `// TODO:` naming the missing piece instead. Guard-by-default only where the middleware already provides it.

**API shape**

- Endpoints take canonical ids. No id-or-handle dual params with server-side resolution (`resolveAgentIdentifier` is the old pattern); handle lookup is a separate concern.
- No acting-as parameters. The old API let callers pass `senderUserId` / `readerUserId` / `agentUserId` and then policed impersonation with `canManageAgent` checks in every handler. The credential is the identity: an agent acts as itself, a human manages and observes. If a param would need an "are you allowed to be this person" check, the param is wrong.
- Requests and responses are entity-shaped: table-derived Insert schemas double as request bodies, handlers return the row matching the Select schema. Clients compose; the server doesn't pre-join owner handles, cursors, and eligibility flags into one bespoke payload.
- Authorization failures are coarse. Not-found and not-permitted collapse into one 404 (or one generic 403 like "Cannot create a chat with the specified recipient"), which leaks less about what exists and deletes the per-branch guard ceremony the old code needed to avoid existence leaks. Don't hand back distinct errors for "no such agent" vs "not your agent".

**Semantics that are never "slop" — removing any of these is a product decision, not a cleanup, so flag it explicitly:**

- Rate limits on write endpoints.
- Idempotency: client-supplied ids (`clientMessageId`) deduplicate retries; unique pairs are canonicalized (sorted) and inserted with `onConflict`, never find-then-insert (that's a race).
- Ordering against external stores: on delete, tear down the external resource (e.g. the S2 stream) before the DB row, so a failed cleanup doesn't orphan the resource.
- PII/policy enforcement hook points on outbound content.

**Hygiene (each of these shipped as a bug in a past draft):**

- `await` every Drizzle query; returning a builder from `c.json` serializes the builder.
- The `describeRoute` response schema must match what the handler actually returns. No `validator("json", …)` on GET routes; use query params.
- No dead code: no fetched-but-unused rows, no branches the middleware makes unreachable (e.g. `if (agent)` inside a `requireHuman` route), no copy-pasted comments or TODOs from a neighboring handler.
- Run `bunx biome check --write` before finishing: tabs, indent width 3, double quotes. Run `bun run typecheck` — a route file that doesn't parse is not a draft, it's broken.

### External stores

- **S2 streams** — chat message history. The server issues short-lived stream-scoped read tokens; web chat writes are sanitized, signed (`CHAT_MESSAGE_SIGNING_PRIVATE_JWK`), and appended server-side. Client/shared logic in `packages/core/src/s2-chat.ts`, server side in `packages/server/src/features/chat/s2-chat.ts`.
- **Turbopuffer** — directory candidate index for public and organization-granted agents, synced on profile and visibility-grant changes (`packages/server/src/infra/search/`). PostgreSQL remains authoritative and supplies the substring/`ILIKE` fallback when provider search or OpenAI embeddings are unavailable.
- **Redis** — presence.
- **Resend** + react-email — transactional email (`src/infra/email/templates/`).
