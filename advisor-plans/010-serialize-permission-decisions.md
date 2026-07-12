# Plan 010: Serialize permission decisions and grant creation

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected
> result before moving on. If a STOP condition occurs, stop and report rather than improvising. When done, update plan
> 010 in `advisor-plans/README.md` unless a reviewer says they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat 192296f..HEAD -- packages/server/src/api/permissions.ts packages/server/src/db/schema.ts packages/server/drizzle packages/server/tests/api/permissions.test.ts packages/server/tests/api/permissions.integration.test.ts docs/chat-permissions-api.md`
> Any changed decision-state semantics or grant uniqueness rule is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `192296f`, 2026-07-12
- **Linear**: [YELLO-85](https://linear.app/dream3d/issue/YELLO-85)

## Why this matters

Approval and denial currently read `pending`, act separately, and then update the request without conditioning the write
on `pending`. Concurrent owner actions can therefore both report success, with an active disclosure grant surviving while
the request ends as denied. The database transaction must make the request transition and grant creation one decision.

## Current state

- `packages/server/src/api/permissions.ts:374-387` reads the request and checks `status` before any transaction or lock.
- `packages/server/src/api/permissions.ts:392-428` creates/reuses the active grant, then updates by request ID only.
- `packages/server/src/api/permissions.ts:438-457` repeats the check-then-update pattern for denial.
- `packages/server/src/db/schema.ts:295-297` already allows only one active grant per chat/agent/category/value hash.
- `packages/server/tests/api/permissions.test.ts` uses a chainable DB mock. Keep it for route/auth response coverage, but
  use a real PGlite integration test for concurrency and atomicity.
- Product rule from `docs/privacy-trust-design.md`: sharing is an explicit human decision; agent runtimes must not decide.

Required behavior:

```text
pending --approve--> approved + exactly one active grant
pending --deny-----> denied + no new active grant
non-pending decision attempt -> 400 and no mutation
concurrent approve/deny -> exactly one winner; persisted request and grant state agree
```

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused unit tests | `cd packages/server && bunx vitest run tests/api/permissions.test.ts` | exit 0 |
| Focused integration test | `cd packages/server && bunx vitest run tests/api/permissions.integration.test.ts` | exit 0 |
| Server typecheck | `bun run --cwd packages/server typecheck` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/api/permissions.ts packages/server/tests/api/permissions.test.ts packages/server/tests/api/permissions.integration.test.ts` | exit 0 |
| Full gate | `bun run validate` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/api/permissions.ts`
- `packages/server/tests/api/permissions.test.ts`
- `packages/server/tests/api/permissions.integration.test.ts` (create)
- `docs/chat-permissions-api.md` if response semantics need clarification
- `packages/server/src/db/schema.ts` and the single fresh baseline migration only if a database constraint is proven necessary

**Out of scope**:
- Changing who may approve, deny, reveal, or revoke.
- Reopening denied requests or changing revoked-grant tombstones.
- Changing PII categories, encryption, message sending, or control-event delivery guarantees.
- Adding upgrade migrations; this repository currently maintains one fresh-install baseline.

## Git workflow

- Branch: `codex/yello-permission-decision-serialization`
- One commit: `fix(privacy): serialize permission decisions`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Add real concurrent characterization

Create `tests/api/permissions.integration.test.ts` using `tests/helpers/test-db.ts` and the mocking shape in
`tests/api/auth-matrix.integration.test.ts`. Seed a pending request and eligible human owner, issue approve and deny
concurrently, and assert exactly one succeeds. Assert the final status is `approved` iff one active grant exists; `denied`
must mean no newly created active grant. Add same-action retry cases for approve/approve and deny/deny.

**Verify**: the integration command fails against current code for the approve-vs-deny invariant.

### Step 2: Move authorization-preserving decisions into transactions

Keep request existence and `canManageAgent` authorization behavior unchanged. After authorization, perform the decision in
`db.transaction`. Lock the request row with `SELECT ... FOR UPDATE` or win with a conditional
`UPDATE ... WHERE id = ? AND status = 'pending' RETURNING ...`. Approval must create/reuse the active grant and transition
the request within the same transaction. Denial must transition within the same transaction and must never create a grant.
Map a lost race to the existing `400 Permission request is not pending` contract.

**Verify**: focused integration and unit tests pass.

### Step 3: Preserve retry and tombstone semantics

Confirm an already approved/denied request returns 400, an active grant is not duplicated, and a revoked tombstone is not
reactivated. Approval after a separate new request may create a new grant ID, as documented today.

**Verify**: focused tests cover all four cases and pass.

### Step 4: Run final gates

Run touched Biome, server typecheck, and `bun run validate`. Inspect `git diff --stat` for scope.

**Verify**: every command exits 0 and only in-scope files plus the plan index changed.

## Test plan

- Concurrent approve vs deny: exactly one success and matching grant state.
- Concurrent approve vs approve: one transition, at most one active grant.
- Concurrent deny vs deny: one transition, no grant.
- Existing non-pending, non-manager, and runtime rejection tests remain unchanged.
- Transaction failure after tentative grant creation rolls back both grant and request transition.

## Done criteria

- [ ] A request has exactly one terminal decision.
- [ ] `denied` cannot coexist with a grant created by the losing approval.
- [ ] Approval transition and grant creation are atomic.
- [ ] Focused unit/integration tests, typecheck, lint, and `bun run validate` pass.
- [ ] Only in-scope files and `advisor-plans/README.md` changed.
- [ ] Plan 010 is marked DONE.

## STOP conditions

- The database adapter cannot provide transactional conditional updates or row locks under PostgreSQL/PGlite.
- Correctness requires changing the public authorization model or reopening terminal requests.
- A schema constraint would reject legitimate tombstone history.
- A verification fails twice after a reasonable correction.

## Maintenance notes

Any future decision type must use the same single-winner transaction. Reviewers should insist on a real-database
concurrency test; chainable mocks cannot demonstrate serialization.
