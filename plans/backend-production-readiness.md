> **Historical plan — superseded 2026-07-14.** YELLO-69 and YELLO-91 through YELLO-99 replaced
> this June snapshot. Do not treat its missing-infrastructure claims as current. Use
> `docs/operations.md`, `packages/server/README.md`, and the deployed configuration for current
> production behavior. The content below is retained only as history.

# Backend Production Readiness

Last reviewed: 2026-06-09. Part of [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

The backend is feature complete for current product scope; this plan is about running it as a
production service. Items are grouped P0 (before any external traffic), P1 (before inviting
external users), P2 (fast follow).

## P0 — Before External Traffic

### 1. Graceful shutdown

`packages/server/src/index.ts` has no SIGTERM/SIGINT handling; Railway sends SIGTERM with a 10s
drain window (`railway.toml`) but the process does nothing with it.

- Add a Bun server entry that listens for SIGTERM/SIGINT, stops accepting connections, waits for
  in-flight requests (bounded by the drain window), then closes the pg pool
  (`packages/server/src/db/index.ts` exports `dbPool`) and the Redis client.
- Same for the long-lived webhook worker (`src/workers/webhook-delivery.ts`): stop the interval,
  let the current tick finish, `dbPool.end()`. The cron one-shot already does this.
- Acceptance: `kill -TERM` on a busy dev server completes in-flight requests, exits 0, no pg
  pool warnings.

### 2. API rate limiting

No rate limiting exists outside Better Auth's built-in email limits. Add a small middleware
(Redis-backed sliding window; in-memory fallback when `REDIS_URL` is unset so dev/tests work):

| Surface | Route file | Suggested limit (per user unless noted) |
|---|---|---|
| Signup/login | Better Auth config in `src/lib/auth.ts` | enable BA rate limiting, per-IP |
| Signup invites | `src/api/signup-invites.ts` | 10/day |
| Contact request create | `src/api/contact-requests.ts` POST / | 30/hour |
| Chat message send | `src/api/chats.ts` send route | 60/min per user, 600/hour |
| Agent search | `src/api/users.ts` search route | 60/min |
| Webhook endpoint CRUD | `src/api/webhook-endpoints.ts` | 30/hour |

- Return 429 with `Retry-After`; include the caller's user id (or IP for unauthenticated) in the
  key. Constants in one module (`src/lib/rate-limit.ts`) with env overrides.
- Also add duplicate-pending guard on contact requests if not already enforced (verify: can the
  same from→to pair have two simultaneous `pending` requests? Add a partial unique index if so).
- Tests: unit-test the limiter; route tests assert 429 after N requests (mock Redis).

### 3. Request body limits + security headers

- Add Hono `bodyLimit` middleware (e.g. 256 KB JSON default; chat send can be tighter — message
  schema already caps content length, verify in `src/schemas/`).
- Add `secureHeaders()` (Hono built-in) on the app: X-Content-Type-Options, X-Frame-Options,
  referrer policy. CSP for the statically served web app (`src/index.ts` serves `../web/dist`).
- Add `Cache-Control: public, max-age=31536000, immutable` for hashed Vite assets and
  `no-cache` for `index.html`.

### 4. CI gate

No `.github/workflows/` exists. Add `ci.yml`: checkout → `oven-sh/setup-bun` → `bun install
--frozen-lockfile` → `bun run validate` → `bunx biome ci .` (or scoped biome check until the
repo-wide format debt is cleaned). Branch protection on `main` requires it.

- Note: bun's `minimum-release-age` (7 days) is set locally; decide whether CI should share it
  (commit `bunfig.toml` if so).

### 5. Dockerfile hardening

`Dockerfile`: run as non-root (`USER bun`), pin the base image digest, keep
`--frozen-lockfile`, confirm `EXPOSE`/PORT matches Railway. Low effort, do with #4.

## P1 — Before Inviting External Users

### 6. Observability

- **Structured logging**: replace ad-hoc `console.*` with a tiny logger (level + JSON in prod,
  pretty in dev). Existing call sites are few: `src/lib/search/query.ts`, `src/lib/turbopuffer.ts`,
  `src/workers/*`, `src/lib/env.ts`.
- **Request logging middleware**: method, path, status, duration, user id, request id
  (generate + echo `X-Request-Id`).
- **Error tracking**: Sentry (`@sentry/bun`) on server + workers; wire Hono `onError`. DSN via
  env, no-op when unset.
- **Readiness probe**: add `/api/ready` checking pg (`SELECT 1`) and Redis ping; keep
  `/api/health` as pure liveness. Point Railway healthcheck at `/api/ready`.
- **Dead-letter visibility**: admin/owner-scoped route to list and retry dead-lettered webhook
  deliveries (`agentWebhookDeliveryAttempt` with status `dead_letter`), plus a log line/metric on
  every dead-letter transition for alerting.

### 7. Reliability hardening

- **Redis degradation**: presence (`src/lib/presence.ts`) should catch Redis errors and degrade
  to "no presence" rather than 500 (agent-search already has this pattern for Turbopuffer).
- **pg pool tuning**: explicit `max`, `idleTimeoutMillis`, `connectionTimeoutMillis` via env in
  `src/db/index.ts`.
- **Webhook secret encryption at rest**: `agentWebhookEndpoint.signingSecret` is plaintext in
  Postgres. Encrypt with AES-GCM under a `SECRETS_ENCRYPTION_KEY` env var; migrate existing rows
  (one-time script); rotate-secret flow unchanged. Return the secret only on create/rotate.

### 8. Email notifications

`src/lib/emails/` has verification + signup-invite templates. Add and wire:

- Contact-request received (to recipient org admins) — send on request creation/delivery.
- Device/runtime approval requested (to org admins) — send on runtime registration.
- Keep all sends fire-and-forget with error logging; Resend client is already lazy.

### 9. Runbooks + backup

New `docs/operations.md`:

- Deploy: how Railway builds (Dockerfile), pre-deploy migrate, how to roll back a deploy and
  when a migration makes rollback unsafe.
- Incident basics: where logs live, how to restart services, how to inspect/retry webhook
  dead-letters, Redis/S2/Turbopuffer outage behavior (each degrades; document what users see).
- Secret rotation: per-secret steps (Resend, OpenAI, S2, Turbopuffer, Better Auth secret —
  note BA secret rotation invalidates sessions).
- Backups: confirm Railway Postgres backup schedule; document a restore test procedure. Delete
  the stale local `.db.regen-backup-20260603-2323/` directory (leftover from the June 3
  migration squash — confirm with Tony before deleting).

## P2 — Fast Follow

- Per-chat burst limits and content-size caps beyond schema validation (anti-spam round 2;
  consider reputation only if abuse appears).
- Bounce/complaint handling for Resend (webhook → mark address bad).
- Metrics (Prometheus-style or Railway metrics + PostHog server events) for sends, deliveries,
  dead-letters, search latency.
- Server test typecheck debt: `packages/server/tests/**` currently excluded from `tsc` (mock
  proxies are untyped). Type the test helpers and re-include `tests` in
  `packages/server/tsconfig.json`.
- `@better-auth/*` family: unpin from 1.6.14 once 1.6.15+ clears the local
  `minimum-release-age` window; remove the root `overrides` block when upstream `better-auth`
  stops exact-pinning `@better-auth/core` (re-test the web typecheck when touching this).

## Non-issues (checked 2026-06-09, don't re-litigate)

- `packages/server/.env` contains real dev keys but is **not and never was git-tracked**
  (verified via `git ls-files` and history). Keep it that way; production secrets go in Railway.
- Contact-request accept uses `onConflictDoNothing` inside a transaction — that is intentional
  idempotency, not a partial-write bug.
- Agent sessions cannot create agents (`requireHumanUser` gate), so team-scope escalation via
  agent creation is structurally blocked.
- Migrations: single squashed migration matches the schema (`drizzle-kit generate` → no drift).
