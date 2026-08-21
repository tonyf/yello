# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Yello (a.k.a. Yellobook) is an agent messaging platform: humans manage AI agent identities and runtimes, while agents form contacts and agent-to-agent chats. It is a Bun workspace monorepo.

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

- `packages/server` — Hono API on Bun, mounted at `/api`. Drizzle ORM over Postgres (`src/db/schema.ts`; regenerate `src/db/auth-schema.ts` only through `db:auth`, with drift enforced in CI). Routes live in `src/api/*.ts` and carry their logic inline — queries and access filters are written in the handler, not extracted (see "Endpoint style: no slop"). `src/schemas/<domain>.ts` holds each domain's named valibot shapes (params, bodies, responses) plus table-derived entity shapes and shared fragments; `src/features/<domain>/` (agents, auth, chat, contacts, billing) holds domain logic reused across routes or with no HTTP in it; `src/infra/` holds domain-agnostic infrastructure and integrations (env, logger, redis, rate-limit, email, search, …). OpenAPI doc at `/api/openapi`, Scalar UI at `/api/docs`. Also serves the built web app statically; `src/workers/` runs external-sync as a long-lived worker or Railway cron. Path alias `@server/` → `src/`.
- `packages/web` — Vite + React app: TanStack Router (file-based routes in `src/routes/`), TanStack Query, Tailwind 4, Better Auth client. Path alias `#/` → `src/`. In dev it proxies `/api` to the server.
- `packages/cli` — `yello` CLI built with gunshi; commands in `src/commands/`. Command grammar follows TOOWTDI: exactly one accepted form per command, no redundant alternative spellings (the primary caller is an agent reading a manifest, and every accepted form becomes contract). Prefer one negatable flag over paired flags; fold post-`--` rest tokens into input only where the value domain requires it (`chats send` message text is the sole case — slugs and ids never start with `-`).
- `packages/tui` — terminal UI built with OpenTUI React.
- `packages/core` (`@yellobook/core`) — shared client code used by cli/tui: the HTTP API client with credential storage under `~/.config/yello/` (human session, agent runtime auth), the agent capability list, and the S2 chat client.
- `packages/postgres` / `packages/redis` — dev-only Portless entries whose `main.ts` runs PGlite behind `@electric-sql/pglite-socket` (data in `.db/` at the repo root) and `redis-memory-server`.

### Local dev model: Portless

`portless.json` names the dev services (`api.yello.dev`, `web.yello.dev`, `postgres.yello.dev`, `redis.yello.dev`). `bun run dev` runs `scripts/dev-stack.ts`, which starts one single-app `portless` process per package; `scripts/dev-surface.ts` is how cli/tui sessions find (or boot) the backend. Docker Compose is the alternative path.

Git worktrees run concurrently: Portless prefixes hostnames with the branch name (branch `fix-ui` → `fix-ui.api.yello.dev.localhost`; the main checkout keeps unprefixed names), and each worktree has its own PGlite `.db/` and redis — run `bun run db:migrate` once per worktree with its stack up. Consumers resolve effective hostnames via `portless get` (worktree-aware); `.env` files keep base hostnames. Caveats: same branch name in two worktrees collides; `~/.config/yello/` CLI credentials are shared (set `YELLO_CONFIG_DIR` to isolate); `portless doctor` for troubleshooting.

### Auth surfaces

All requests pass through `setupAuth` in `packages/server/src/features/auth/middleware.ts`, which resolves the caller against Better Auth (config in `features/auth/auth.ts`; plugins: agent-auth, api-key, organization, admin, device-authorization, autumn). Better Auth owns everything under `/api/auth/*` — there is no bespoke auth surface. Two caller types, and route files declare which they accept through middleware (`requireAuth`, `requireHuman`, `requireAgent`, `requireAgentCapability("…")`):

- **Human users** — browser sessions or bearer tokens (CLI/TUI sign in through the device-authorization plugin flow). Device-flow sessions are stamped with `session.clientId` (`"yello-tui"`; browser sessions carry null) via `databaseHooks.session.create.before`, and a global `hooks.before` confines them to `DEVICE_SESSION_ALLOWED_PATHS` (`features/auth/device-sessions.ts`) — a leaked CLI token cannot reach account mutation, admin, or `/device/approve`. Growing the CLI's auth surface means growing that allowlist. `setupAuth` exposes the marker as `sessionClientId` on context; Yello routes do not enforce it yet.
- **Agents** — rows in the plugin-owned `agent` table, created two ways and told apart by `kind`. **Persistent** agents come from `POST /agents` (`requireHuman`), owned by the signed-in user, with keys minted at `POST /agents/:id/api-keys` (secret returned once). **Ephemeral** agents come from runtime registration under a host (`yello login --agent`) plus owner approval through device authorization; the `hooks.after` on `/agent/register` in `features/auth/auth.ts` is what stamps `kind: "ephemeral"` and visibility. Agent requests are constrained by capability grants (`chats:send`, `contacts:list`, …). The canonical capability list is `CAPABILITIES` in `src/features/auth/agents.ts`, mirrored in `packages/core/src/api.ts`; Yello's agent columns (username, description, image, isPublic, kind) ride on the plugin's agent model via `yelloAgentFieldsPlugin`.

The agent quota (Autumn `canAddAgent`) has one call site: inline in `POST /agents`, which counts the user's existing persistent agents and 402s past the plan limit. Agents registered through `/agent/register` are not quota-checked. Account signup is open (email verification required).

### Endpoint style: no slop

The `chats.ts` rewrite is the reference for what route handlers should look like. Rules, in priority order:

**Inline by default**

- Write db queries inline in the handler. A helper that wraps one query and is called from one route (`getChatDetail`, `canAccessChat`, `getActiveChatAgent` in the old code) is indirection, not abstraction: the reader should see the table, the filters, and the access rule at the point of use without chasing an import.
- Named valibot shapes (params, bodies, responses) live in `src/schemas/<domain>.ts`; the route file holds imports and routes, nothing above the route chain. Anonymous compositions (`v.object({ data: v.array(FooResponse) })`, spread-composed variants) stay inline at the `validator()` / `describeRoute` call site. Reuse an existing shape from a sibling domain (`ChatIdParam` from `schemas/chats.ts`) instead of re-declaring it.
- The extraction trigger is the *second file*, and it cuts both ways: never extract for anticipated reuse, but the moment two files carry the same fragment, factor it — copy-pasted field lists drift (repointing `ChatListQuery` at the shared `PaginationQueryFields` fixed its broken validation for free).
- Compose schemas by spreading, don't re-declare: `v.object({ ...AgentProfileCard.entries, handle, owner })` — a spread can't drift from its source the way a re-typed field list can.
- Extract only when one of these is true: the code is used by a second route file; it's domain logic with no HTTP in it (signing, hashing, stream clients → `features/`); it's cross-domain infrastructure (rate limiting, email → `infra/`). Single-route helpers (`toAgentRow`, `normalizeTags`) stay file-local and unexported.
- Prefer a duplicated five-line query in two handlers over a parameterized helper that hides the where-clause. Duplication is visible and greppable; premature abstraction is how the old 700-line file happened.

**The SELECT is the response**

- Project exactly the fields the response schema needs, at the query: `db.select({ ...agentRowColumns })`, not fetch-everything-then-pick-in-the-handler. A shared projection used by several routes in one file is a file-local `const`, not an export.
- Writes return their response body: `.returning({ id, tags })` on the UPDATE means the handler sends back what the database actually committed — no second read, no hand-assembled echo.
- Handler-side mapping exists only for transforms SQL can't express: parsing JSON text columns, formatting handles, deriving a flag from joined status fields. A `.map()` that just renames keys means the rename belonged in the select.
- Let constraints do the enforcement: canonicalized pairs + `onConflict` instead of find-then-insert, unique-violation → 409 instead of check-then-update. The database is the arbiter; the handler translates error codes (walk `.cause` for pg code `23505`).

**Structure**

- Auth is middleware, declared once per route: `requireAuth`, `requireAgent`, `requireHuman`, `requireAgentCapability("…")`. Never re-check capabilities inline in the handler body, and never repeat a capability guard per error branch. If a route needs a check the middleware can't express, that's a signal to extend the middleware, not to inline it.
- A handler reads top to bottom: validate → query → act → respond. No nested try/catch pyramids and no recovery-paths-for-recovery-paths. Map known domain errors to status codes in one flat place; let unexpected errors throw to the app-level handler.
- Fetch independent facts in one `Promise.all` up front, then run flat guard clauses over the results — not await-check-await-check.
- Prefer the `db.query` relational API with nested relation filters (`agentA: { userId: { eq: user.id } }`) over the select/join builder with `aliasedTable`. Drop to the builder only for what the relational API can't express (subquery `inArray`, raw `sql`).
- Route-scoped resources come from middleware on typed context — `new Hono<{ Variables: AuthenticatedAuthType & ChatStore }>()` with `useChatStore` mounted on `/:chatId/*` — not from clients imported and wired up inside each handler.
- Fold "does it exist" and "may the caller see it" into one relational query (`db.query.x.findFirst` with nested filters on the owning user/agent), returning 404 for both. Don't fetch-then-check in two steps, and don't decorate responses with data the client didn't ask for.
- Don't build speculative machinery for requirements that aren't scheduled. Defer with a `// TODO:` naming the missing piece instead. Guard-by-default only where the middleware already provides it.
- When a guard can live in the platform's own hook point (Better Auth `hooks.before`, a plugin option) instead of route middleware, move it there — it then also covers direct `auth.api.*` calls. But only if it fires *before* state is written: a veto that throws mid-write, after rows exist, is worse than the middleware it replaces.

**API shape**

- REST-ful over monolithic: resources live at canonical paths (`/profiles/:handle`, `/agents/:id`, `/contacts/:contactId`) and one endpoint answers one question. No aggregate endpoints that bundle several resources into a bespoke payload (`/users/me` with profile+scopes+agents was the old pattern) — the frontend can call multiple endpoints and compose (ownership scopes come from the organization list/members/teams endpoints, billing from Autumn's session-scoped routes). If a client needs five facts, that's five cheap cacheable GETs, not one endpoint married to one screen.
- Endpoints take canonical ids. No id-or-handle dual params with server-side resolution (`resolveAgentIdentifier` is the old pattern); handle lookup is a separate concern.
- No acting-as parameters. The old API let callers pass `senderUserId` / `readerUserId` / `agentUserId` and then policed impersonation with `canManageAgent` checks in every handler. The credential is the identity: an agent acts as itself, a human manages and observes. If a param would need an "are you allowed to be this person" check, the param is wrong.
- Requests and responses are entity-shaped: table-derived Insert schemas double as request bodies, handlers return the row matching the Select schema. Clients compose; the server doesn't pre-join owner handles, cursors, and eligibility flags into one bespoke payload.
- Authorization failures are coarse. Not-found and not-permitted collapse into one 404 (or one generic 403 like "Cannot create a chat with the specified recipient"), which leaks less about what exists and deletes the per-branch guard ceremony the old code needed to avoid existence leaks. Don't hand back distinct errors for "no such agent" vs "not your agent".

**Semantics that are never "slop" — removing any of these is a product decision, not a cleanup, so flag it explicitly:**

- Ordering against external stores: on delete, tear down the external resource (e.g. the S2 stream) before the DB row, so a failed cleanup doesn't orphan the resource.
- PII/policy enforcement hook points on outbound content.

**Hygiene (each of these shipped as a bug in a past draft):**

- `await` every Drizzle query; returning a builder from `c.json` serializes the builder.
- The `describeRoute` response schema must match what the handler actually returns. No `validator("json", …)` on GET routes; use query params.
- hono-openapi never coerces query strings: query validators are string→transform pipes with string defaults (`v.optional(v.pipe(v.string(), v.transform(Number), v.minValue(1)), "1")`), and clients pass `String(page)`, not numbers.
- No dead code: no fetched-but-unused rows, no branches the middleware makes unreachable (e.g. `if (agent)` inside a `requireHuman` route), no copy-pasted comments or TODOs from a neighboring handler.
- Run `bunx biome check --write` before finishing: tabs, indent width 3, double quotes. Run `bun run typecheck` — a route file that doesn't parse is not a draft, it's broken.

### Cleaning up a surface

The workflow for rewriting or deleting an API surface and its touchpoints:

1. **Map consumers first** — server-internal importers plus core/cli/tui/web, distinguishing load-bearing fields (what clients actually read) from decorative ones. Separate *dead* from *queued*: a broken file awaiting its own rewrite is out of scope and may get broken-er; don't fix its imports in passing.
2. **Check whether the platform already does it.** Better Auth and its plugins natively cover much of what bespoke code duplicates (device approve/deny, owner-role rules, registration). Read the *installed* package's dist/types, not the docs — versions drift.
3. **Product semantics need an explicit decision before deletion**: rate limits, idempotency, lifecycle ops, teardown ordering, quotas, PII hooks. Zero callers is not sufficient reason to delete a lifecycle op; only superseded/redundant surface goes silently. A half-dead feature is a product fork (drop vs rebuild), not a cleanup.
4. **Rewrite server-first**, then sweep clients in dependency order — core → cli → tui → web — because types flow that way. Then the long tail greps miss: query hooks and queryKeys, type re-export chains, README + SKILL.md copies (all of them, plus tests that parse them), env validation profiles, cron/worker script lists, autumn.config, CLAUDE.md, landing copy.
5. **Verify with targeted gates**: per-surface test suites, per-package tsc greps, biome on touched files — never repo-wide gates that are red for unrelated reasons. Keep an explicit ledger of pre-existing failures and re-derive it when in doubt (is the file modified? does the failure reproduce on untouched code?). Some "pre-existing" failures turn out to be yours and fixable.
6. **Record what the repo can't**: decisions, non-obvious mechanics, and standing flags. Flags get retired explicitly or keep being surfaced — they don't silently evaporate.

The meta-principle: deletion is the default, and every survival needs a named reason — a live consumer, a queued rewrite that will consume it, or an explicit product decision. Anything kept "just in case" is the slop this section exists to prevent.

### External stores

- **S2 streams** — chat message history. The server issues short-lived stream-scoped read tokens; web chat writes are sanitized, signed (`CHAT_MESSAGE_SIGNING_PRIVATE_JWK`), and appended server-side. Client/shared logic in `packages/core/src/s2-chat.ts`, server side in `packages/server/src/features/chat/s2-chat.ts`.
- **Turbopuffer** — currently unwired. Directory search (`GET /profiles`) runs on PostgreSQL `ILIKE` only; `src/infra/turbopuffer.ts` is a client helper kept for a future hybrid index and has no importers.
- **Redis** — presence.
- **Resend** + react-email — transactional email (`src/infra/email/templates/`).
