# Plan 004: Enforce the runtime-link state machine in PostgreSQL

> **Executor instructions**: Execute after plan 002. Follow every verification gate and update plan 004 in
> `advisor-plans/README.md` when complete. Stop rather than inventing a new runtime state.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/server/src/db/schema.ts packages/server/drizzle packages/server/src/api/agent-runtimes.ts packages/server/src/lib/agent-runtimes.ts packages/server/tests/migrations/agent-ownership.test.ts packages/server/tests/api/agent-runtimes.test.ts`
> Expected plan-002 migration/test drift is acceptable. Any new state or write pattern is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: HIGH
- **Depends on**: `advisor-plans/002-delete-agent-auth-graphs.md`
- **Category**: migration
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

`agent_runtime_link.status` is free-form text and its claim token/revocation timestamp are independently nullable. A bug,
manual query, or race can therefore persist impossible authorization states such as active-with-token or revoked-without-
timestamp. PostgreSQL constraints should encode the state machine already assumed by the approval/revocation code.

## Current state

- `packages/server/src/db/schema.ts` defines status as text with default `active`, nullable `claimToken`, and nullable
  `revokedAt`; only uniqueness is enforced.
- Current server writes use exactly `pending`, `approving`, `active`, and `revoked`.
- The approving transition supplies a claim token; active/pending/revoked rows clear it. Revocation writes `revokedAt`.
- `packages/server/tests/migrations/agent-ownership.test.ts` currently verifies the partial unique active-link index but
  not legal state combinations.
- This branch intentionally supports only a fresh database. Keep one baseline migration; add no upgrade/backfill SQL.

Target predicates:

```text
status IN ('pending', 'approving', 'active', 'revoked')
(status = 'approving') = (claim_token IS NOT NULL)
(status = 'revoked') = (revoked_at IS NOT NULL)
```

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused migration tests | `cd packages/server && bunx vitest run tests/migrations/agent-ownership.test.ts` | exit 0 |
| Runtime API tests | `cd packages/server && bunx vitest run tests/api/agent-runtimes.test.ts` | exit 0 |
| Schema generation | `bun run db:generate` | exit 0; no additional migration after baseline rebuild |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/server/src/db/schema.ts packages/server/tests/migrations/agent-ownership.test.ts` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/db/schema.ts`
- `packages/server/drizzle/0000_initial.sql`
- `packages/server/drizzle/meta/0000_snapshot.json`
- `packages/server/drizzle/meta/_journal.json` only if deterministic regeneration changes it
- `packages/server/tests/migrations/agent-ownership.test.ts`
- `packages/server/src/api/agent-runtimes.ts` only if a test proves a current write violates the stated predicates
- `packages/server/tests/api/agent-runtimes.test.ts` only with such a write fix

**Out of scope**:
- New runtime states or HTTP contracts.
- Backfills, compatibility locks, or additional migrations.
- Relaxing constraints to accommodate invalid test fixtures.
- Reworking the approval transaction.

## Git workflow

- Work on the current PR branch after plan 002 and preserve its custom trigger SQL.
- One commit: `fix(db): enforce runtime link state transitions`.
- Do not push unless instructed.

## Steps

### Step 1: Add exhaustive accepted/rejected database cases

Extend the PGlite baseline suite with a table-driven matrix. Accept pending/no-token/no-revocation, approving/token/no-
revocation, active/no-token/no-revocation, and revoked/no-token/revocation. Reject unknown status, every inverse token
combination, and every inverse revocation timestamp combination. Assert PostgreSQL constraint failures, not application
validation errors.

**Verify**: focused migration tests fail on the new rejection cases before constraints are added.

### Step 2: Express constraints in Drizzle schema

Use Drizzle `check()` declarations with SQL expressions in the `agentRuntimeLink` table callback. Give stable descriptive
constraint names. Keep the existing partial unique index unchanged.

**Verify**: server typecheck (included in `bun run validate`) recognizes the schema; no `any` or raw untyped escape hatch
is introduced.

### Step 3: Rebuild the clean baseline without losing custom SQL

Regenerate the single baseline artifacts from the final schema using the repository's fresh-baseline workflow. Re-append
all intentionally custom trigger/function invariants, including plan 002's graph cleanup. Do not create `0001`. Compare
the SQL and snapshot to confirm all three new checks exist once and the journal still has one entry.

**Verify**: migration-directory SQL/snapshot counts are each one; focused PGlite tests all pass; `bun run db:generate`
produces no drift.

### Step 4: Validate real server transitions

Run runtime API tests. If a production transition violates a predicate, correct only that write so it atomically sets or
clears the associated token/timestamp. Do not weaken a predicate for stale fixtures.

**Verify**: runtime API and migration tests both pass.

### Step 5: Run final gates

Run touched Biome and `bun run validate`, then inspect the migration directory for extra artifacts.

**Verify**: all commands in the table exit 0; exactly one SQL migration and snapshot remain.

## Test plan

- Four valid state rows insert/update successfully.
- Unknown statuses fail.
- Claim token exists if and only if state is approving.
- Revocation timestamp exists if and only if state is revoked.
- A failed multi-column transition rolls back without partially changing the row.
- Existing partial-active uniqueness still passes its regression test.

## Done criteria

- [ ] PostgreSQL encodes all three target predicates with named checks.
- [ ] Every production runtime transition satisfies them.
- [ ] One migration, one snapshot, one journal entry remain.
- [ ] Schema generation reports no drift.
- [ ] Focused tests, lint, and full validation exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 004 is marked DONE.

## STOP conditions

- Live code contains a fifth runtime state or a legitimate token/timestamp combination outside the target predicates.
- Baseline regeneration would remove a custom invariant and it cannot be restored deterministically.
- Correctness requires migrating existing data.
- Drizzle cannot represent a constraint without snapshot drift; report the exact limitation before choosing manual-only SQL.
- A verification fails twice.

## Maintenance notes

Add every future runtime state to application transitions, PostgreSQL predicates, and the exhaustive PGlite matrix in one
change. Reviewers should reject state additions expressed only in TypeScript.
