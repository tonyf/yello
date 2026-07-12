# Plan 012: Atomically claim and batch webhook delivery attempts

> **Executor instructions**: Follow every step, preserve delivery idempotency headers, and update plan 012 in
> `advisor-plans/README.md` when complete unless a reviewer owns the index. Stop rather than weakening lease ownership.
>
> **Drift check (run first)**:
> `git diff --stat 192296f..HEAD -- packages/server/src/db/schema.ts packages/server/drizzle packages/server/src/lib/webhook-delivery.ts packages/server/src/workers/webhook-delivery.ts packages/server/src/workers/webhook-delivery-once.ts packages/server/tests/lib/webhook-delivery.test.ts packages/server/tests/lib/webhook-delivery.integration.test.ts docs/operations.md docs/webhook-endpoints-api.md`

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none
- **Category**: bug, perf
- **Planned at**: commit `192296f`, 2026-07-12
- **Linear**: [YELLO-84](https://linear.app/dream3d/issue/YELLO-84)

## Why this matters

Workers currently select due rows without claiming them and keep each row eligible throughout network I/O. Overlapping
worker ticks can deliver the same attempt concurrently and race stale attempt counts. A 25-row batch is also sent serially
with one endpoint query per row, so slow endpoints can stall a worker for minutes. Atomic leases plus bounded concurrency
make delivery safe and keep throughput predictable.

## Current state

- `packages/server/src/lib/webhook-delivery.ts:165-183` selects pending/failed due rows without locks or status change.
- `packages/server/src/lib/webhook-delivery.ts:189-200` awaits each attempt sequentially.
- `packages/server/src/lib/webhook-delivery.ts:218-229` queries endpoint data once per attempt.
- `packages/server/src/lib/webhook-delivery.ts:268-279` updates by attempt ID only after network completion.
- `packages/server/tests/lib/webhook-delivery.integration.test.ts` is the real-PGlite exemplar for delivery state.
- Recipients already receive stable `Yello-Delivery-Id`; preserve this idempotency signal because exactly-once network
  delivery is impossible after a process crash.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Delivery tests | `cd packages/server && bunx vitest run tests/lib/webhook-delivery.test.ts tests/lib/webhook-delivery.integration.test.ts` | exit 0 |
| Migration tests | `cd packages/server && bunx vitest run tests/migrations/agent-ownership.test.ts` | exit 0 |
| Schema drift | `bun run --cwd packages/server db:auth:check` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/db/schema.ts packages/server/src/lib/webhook-delivery.ts packages/server/src/workers/webhook-delivery.ts packages/server/src/workers/webhook-delivery-once.ts packages/server/tests/lib/webhook-delivery.test.ts packages/server/tests/lib/webhook-delivery.integration.test.ts` | exit 0 |
| Full gate | `bun run validate` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/db/schema.ts`
- the existing single fresh baseline under `packages/server/drizzle/`
- `packages/server/src/lib/webhook-delivery.ts`
- `packages/server/src/workers/webhook-delivery.ts`
- `packages/server/src/workers/webhook-delivery-once.ts`
- `packages/server/tests/lib/webhook-delivery.test.ts`
- `packages/server/tests/lib/webhook-delivery.integration.test.ts`
- `packages/server/tests/migrations/agent-ownership.test.ts`
- `docs/operations.md`, `docs/webhook-endpoints-api.md`

**Out of scope**:
- Destination SSRF policy (plan 011).
- Chat/reveal enqueue outbox (plan 013).
- Exactly-once claims across a crash after the receiver accepts the request.
- Changing webhook payloads, signatures, retry limits, or manual retry authorization.

## Git workflow

- Branch: `codex/yello-webhook-attempt-leases`
- One commit: `fix(webhooks): lease delivery attempts`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Specify a recoverable lease state

Add stable claim ownership and expiry fields (for example `claimToken`, `claimExpiresAt`) or an equivalent explicit
processing state. A claim must expire so crashes recover. Terminal delivered/dead-letter rows must be unclaimable. Update
the one fresh baseline and migration invariants; do not add an upgrade migration.

**Verify**: migration tests prove claim fields/state accept valid recoverable combinations and reject or ignore terminal
rows as appropriate.

### Step 2: Claim a bounded batch atomically

In one transaction, select due work with PostgreSQL `FOR UPDATE SKIP LOCKED`, assign a unique worker/claim token and expiry,
and return attempt plus endpoint fields needed for delivery. Remove the per-attempt endpoint lookup. Include expired claims
as reclaimable work. Preserve the configured batch-size limit.

**Verify**: two concurrent claim calls receive disjoint attempt IDs; an expired claim is reclaimed; an active claim is not.

### Step 3: Make completion conditional on lease ownership

Every delivered/failed/dead-letter update must include the claim token in its predicate and clear claim fields. A stale
worker that lost its lease must not overwrite a newer result. Manual retry must clear any expired claim and reject or
explicitly handle an active claim.

**Verify**: stale-token completion updates zero rows and does not alter the current state.

### Step 4: Deliver with bounded concurrency

Process the claimed batch with a small configurable concurrency limit (default 4 or another documented value), not
unbounded `Promise.all` and not serial awaiting. Keep result counters deterministic and ensure one failure does not cancel
other claimed attempts. Add worker configuration/documentation if exposed through an environment variable.

**Verify**: a controlled fake transport observes at most the configured concurrency and the batch completes faster than
serial behavior without timing-fragile wall-clock assertions.

### Step 5: Run final gates

Run migration, delivery, schema-drift, lint, and full validation commands. Confirm the migration directory still contains
one baseline SQL file and one matching snapshot.

**Verify**: all commands exit 0; scope is clean.

## Test plan

- Two workers claim disjoint rows concurrently.
- Active claims are skipped; expired claims recover.
- Stale workers cannot finalize another worker's lease.
- Endpoint fields are fetched in the claim query, not N+1.
- Bounded concurrency is enforced across success/failure mixtures.
- Retry, dead-letter, signature, and manual requeue regressions remain green.

## Done criteria

- [ ] Due work is atomically and recoverably claimed.
- [ ] Concurrent workers do not intentionally send the same active claim.
- [ ] Final updates require lease ownership.
- [ ] Batch delivery uses bounded concurrency and no endpoint N+1.
- [ ] One fresh baseline remains; all gates pass.
- [ ] Plan 012 is marked DONE.

## STOP conditions

- The intended deployment database cannot support `SKIP LOCKED` or equivalent atomic claims.
- The fresh-baseline policy has changed and upgrade compatibility is now required.
- The design removes stable delivery IDs or promises impossible exactly-once network semantics.
- A verification fails twice.

## Maintenance notes

Plan 013 may enqueue webhook intent differently but should target this claimed-attempt pipeline. Review lease duration versus
request timeout whenever delivery timeout or concurrency changes.
