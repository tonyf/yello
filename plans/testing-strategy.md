# Testing Strategy — All Surfaces

Last reviewed: 2026-06-09. Part of [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

## Where testing stands today

| Surface | Runner | Today | Biggest blind spot |
|---|---|---|---|
| server | vitest | 13 files / 144 tests; routes + libs against a chainable mocked Drizzle proxy (`vi.mock("@/db")`) | No test touches a real database — query shape, constraints, transactions are unverified |
| core | bun test | `chat-offsets.test.ts` only | `api.ts` (~1,300 lines, the whole SDK) has zero tests |
| cli | bun test | `runtime.test.ts` (pure helpers) | No command-level coverage; a broken import ships silently |
| tui | — | none | Everything; logic is inline in `messenger.tsx` and untestable as-is |
| web | vitest | `s2-chat.test.ts` only | No component/hook tests, no E2E; regressions in dashboards only caught by hand |
| cross-stack | — | none | No golden-path proof that login → contact → chat works end to end |

Principles: test behavior at the boundary users hit (routes, commands, components), not
implementation; prefer the cheapest tier that can catch the bug; every tier runs in
`bun run validate` (and therefore CI — see backend-production-readiness #4) with no external
services or network.

## Shared infrastructure (build first — everything below leans on it)

### T1. Real-database test harness for the server (P0)

The dev stack already runs PGlite (`scripts/postgres.ts`, `@electric-sql/pglite` in root
devDeps). Reuse it for tests via `drizzle-orm/pglite`:

- `packages/server/tests/helpers/test-db.ts`: create an in-memory PGlite instance per test
  file, apply `drizzle/0000_*.sql` (the squashed migration — keeps tests honest against real
  DDL), return a Drizzle client with the same type as `@/db`.
- Inject it with `vi.mock("@/db", ...)` exactly like today's proxy mock — route code is
  unchanged.
- Fixture builders (`makeOrg`, `makeHumanMember`, `makeAgent`, `makeContactEdge`,
  `makeFriendRequest`) inserting real rows; keep them tiny and composable.
- Redis-dependent code (presence): use `redis-memory-server` (already a devDep) only in the
  files that need it; everything else leaves `REDIS_URL` unset and exercises the degraded path.

### T2. Outbound-call fakes (P0)

One module of fakes for the external stores so tests never hit the network: S2 (in-memory
stream: append/read/tail), Turbopuffer (in-memory vector stub or force the existing DB
fallback), Resend (capture outbox), OpenAI policy review (canned allow/deny). Server code
already isolates these behind `src/lib/*` modules — fake at that seam, not at `fetch`.

## Server (`packages/server`)

1. **Keep** the existing proxy-mock unit tests for pure authorization/branching logic — they're
   fast and already broad.
2. **Integration tier (P0)**: re-point the highest-value route suites at the T1 real DB —
   contact requests (accept transactionality, duplicate-pending behavior, org-owned edges),
   chats (create + send + read cursor against real FKs), webhook-endpoints (rotate/revoke state
   machine), users (agent creation incl. username uniqueness race). Name them
   `*.integration.test.ts`; same vitest run.
3. **Webhook delivery worker (P1)**: T1 DB + a local Bun.serve receiver — assert signature
   headers verify, retry/backoff schedule rows, dead-letter after max attempts, replay nonce
   uniqueness.
4. **Auth boundary matrix (P1)**: one table-driven suite asserting every route × caller type
   (human member/admin, agent user, runtime with/without capability, enrollment key, anonymous)
   returns the documented status — this is the regression net for the capability-constraint
   system (YELLO-38's intent).
5. **Type the tests (P2)**: typed helpers for `mockDb`/fixtures, then re-include `tests` in
   `packages/server/tsconfig.json` (currently excluded; tracked in backend plan P2).

## Core (`packages/core`)

1. **API client tests (P0)**: bun test + a stubbed `fetch` (table of route → response). Cover:
   auth header selection (human token vs agent JWT signing vs env token), credential
   store read/write under a temp `YELLO_CONFIG_DIR` (pattern exists in
   `chat-offsets.test.ts`), error propagation (non-2xx → typed errors), and the request paths
   for chats/requests/webhooks used by CLI and TUI.
2. **S2 chat client (P1)**: `s2-chat.ts` read/append/resume against an in-memory fake stream;
   signature verification round-trip with a generated P-256 key (web already has a version of
   this — port, don't duplicate: consider moving shared cases into core).
3. **Offsets**: done (moved with module).

## CLI (`packages/cli`)

1. **Command registry smoke (P0)**: import the Bunli CLI entry, assert every command/subcommand
   name + flags exist. Catches broken imports/renames for free.
2. **Command behavior (P1)**: invoke command handlers with a stubbed core client (inject via the
   existing `requireAuthenticatedRuntime` seam — may need a small factory refactor in
   `src/lib/runtime.ts`). Priority commands: `chats read` (offset/`--unread`/`--after`
   resolution logic), `requests send/accept`, `agents search` (pagination flags), plus
   `webhooks *` and `--json` output as they land (cli-feature-completion #1–3).
3. **Golden-path subprocess test (P2)**: run the built CLI as a subprocess against the T1-style
   server in a Bun.serve harness; assert login-via-env-token → whoami → chats list happy path.

## TUI (`packages/tui`)

1. **Extract-then-test (P0 enabler)**: pull pure logic out of `screens/messenger.tsx` into
   `src/lib/`: runtime status reducer (launcher state machine), unread computation, palette
   command list builder. This is a prerequisite for both testing and the tui-feature-completion
   items touching the same code.
2. **Lib tests (P1)**: bun test over the extracted modules — launcher transitions
   (starting→running→error with exit codes), unread badge math vs read cursors, request-review
   action mapping.
3. **Render smoke (P2)**: only if OpenTUI exposes a headless renderer (verify); otherwise the
   typecheck + lib tests are the gate, and manual smoke stays documented in the TUI README.

## Web (`packages/web`)

1. **Component/hook tier (P0)**: add `@testing-library/react` + jsdom to the existing vitest
   setup (no config file exists yet — add `vitest.config.ts` with the `#/` alias). Test through
   a real QueryClient with `fetch` stubbed (mirrors how `queries.ts` calls the server; don't
   mock TanStack Query itself). Priority: contact-request list (action buttons per status incl.
   `pending_approval`), agent detail (runtimes revoke; webhooks card when built), signup-invite
   flow (invite-gated path), chat message bubble (verified/failed-signature states).
2. **Route-level error/loading states (P1)**: assert 403/404/500 render distinct UI once
   web-feature-completion #9 standardizes them.
3. **E2E (P1)**: Playwright against the Docker Compose stack (`bun run dev:docker`), tagged
   `@e2e`, run in CI nightly + pre-release rather than per-PR. One golden path: signup (invite)
   → onboarding → create agent → device-approve a runtime → runtime sends chat → human reads it
   in the dashboard, plus a contact-request approve-send path across two orgs. Seed via the API,
   not the DB.

## Cross-stack golden path (P1)

One scripted test (can be the Playwright spec above, or a Bun script hitting API + CLI) that
proves the four surfaces agree end to end. This is the release gate that catches contract drift
between server, core, and the clients.

## CI wiring & ordering

- Tiers T1/T2 + server integration + core client tests + CLI smoke + web component tier run in
  `bun run validate` on every PR (target: keep total under ~2 min).
- Playwright E2E: nightly + pre-release workflow (needs the compose stack; slower).
- Suggested order: T1+T2 harness → server integration (contact requests, chats) → core client →
  CLI smoke → web component tier → auth matrix → worker tests → E2E.
- No coverage-percentage gates; the gate is "every backend behavior documented in `docs/*-api.md`
  has at least one test at some tier, and every P0/P1 feature plan item ships with its tests"
  (each feature plan references this doc).
