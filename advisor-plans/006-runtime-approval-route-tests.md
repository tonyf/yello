# Plan 006: Add route-level runtime approval tests

> **Executor instructions**: Execute after plan 001. Add tests and only the smallest production test seams needed. Follow
> all gates and update plan 006 in `advisor-plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/web/src/routes/device/approve.tsx packages/web/src/lib/queries.ts packages/web/src/lib/device-auth.ts packages/web/src/lib/device-auth.test.ts packages/web/src/test-setup.ts`
> Stop if approval/rollback semantics differ from the excerpts below.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: `advisor-plans/001-block-native-agent-approval.md`
- **Category**: tests
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

The device-approval page performs a multi-step authorization workflow: optional Yello agent creation, runtime approval,
conditional rollback, denial, and user-visible error recovery. Existing tests cover helper classification but not the
React route that coordinates those effects. Route tests must pin the behavior most likely to regress during authorization
refactors.

## Current state

- `packages/web/src/routes/device/approve.tsx` keeps an `ApprovalState` and performs orchestration inside
  `handleApprove()` and `handleDeny()`.
- New-agent approval POSTs `/api/users`, then calls `approveRuntime.mutateAsync()`.
- It deletes the new agent only when the thrown value is `RuntimeApprovalError` with `canRollbackNewAgent === true`.
- Ambiguous/retryable failures intentionally preserve the created agent; rollback deletion failure appends
  “could not be removed automatically.”
- `packages/web/src/lib/device-auth.test.ts` tests classification helpers but does not mount the route.
- The web test stack is Vitest + Testing Library; model route mocks after
  `packages/web/src/routes/dashboard/organizations/$slug.test.tsx`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused route tests | `cd packages/web && bunx vitest run src/routes/device/approve.test.tsx src/lib/device-auth.test.ts` | exit 0 |
| Web typecheck | `bun run --cwd packages/web typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/web/src/routes/device/approve.tsx packages/web/src/routes/device/approve.test.tsx` | exit 0 |

## Scope

**In scope**:
- `packages/web/src/routes/device/approve.test.tsx` (create)
- `packages/web/src/routes/device/approve.tsx` only for minimal exports/dependency seams
- `packages/web/src/lib/device-auth.ts` and its test only if extracting a pure orchestration helper is demonstrably smaller

**Out of scope**:
- UI redesign, copy changes, capability-selection behavior, or server endpoints.
- Changing rollback classification.
- Snapshot-only tests.
- Refactoring shared query infrastructure.

## Git workflow

- Work on the current PR branch after plan 001.
- One commit: `test(web): cover runtime approval orchestration`.
- Do not push unless instructed.

## Steps

### Step 1: Build a route test harness

Create `approve.test.tsx`. Mock `Route.useSearch`, `Route.useRouteContext`, pending-runtime query data, approve/deny
mutations, toast calls, and `global.fetch`. Prefer exporting `DeviceApprovePage` for direct rendering. If TanStack's route
object prevents reliable mocking, extract only the orchestration into a small hook or pure function; keep rendered UI and
production behavior unchanged.

**Verify**: one smoke test renders pending runtime metadata and the approval form without real network calls.

### Step 2: Cover existing-agent and denial paths

Test successful approval of an existing agent with exact payload capabilities and success state. Test denial with exact
agent/code/reason payload and denied state. Assert controls cannot double-submit while mutation state is active.

**Verify**: focused tests pass with deterministic mocks.

### Step 3: Cover the complete new-agent rollback matrix

Add tests for:

- successful create then approval: no DELETE rollback;
- definitive `RuntimeApprovalError` with `canRollbackNewAgent`: DELETE created ID;
- ambiguous/retryable approval error: no DELETE;
- plain non-classified error: no DELETE;
- eligible rollback DELETE failure: preserve base message and append cleanup warning;
- create failure: never call approval and never attempt rollback.

Assert request methods, URLs, credentials, JSON bodies, final visible state, and toast text.

**Verify**: focused route/helper tests all pass; each case resets mocks and has no order dependency.

### Step 4: Run all gates

Run web typecheck, touched Biome, and full validation.

**Verify**: all commands in the table exit 0.

## Test plan

The required cases are the smoke, existing-agent success, denial, double-submit guard, and six new-agent outcomes listed
above. Use semantic interaction (`userEvent`, labels, buttons) and explicit effect assertions; do not use broad snapshots.

## Done criteria

- [ ] `approve.test.tsx` mounts the actual route component or a minimal exported production seam.
- [ ] Approval, denial, safe rollback, unsafe rollback avoidance, rollback failure, and create failure are covered.
- [ ] Tests assert exact mutation/network payloads.
- [ ] Production behavior is unchanged except testability seams.
- [ ] Focused tests, typecheck, lint, and full validation exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 006 is marked DONE.

## STOP conditions

- Plan 001 is not complete or approval is no longer routed through Yello's endpoint.
- Reliable route testing requires replacing TanStack Router or query libraries.
- Current rollback rules differ from the documented matrix.
- The change starts redesigning capability selection or new-agent creation.
- A verification fails twice.

## Maintenance notes

Treat this suite as an authorization transaction contract, not a visual snapshot. Any future step added between creation
and activation needs explicit ambiguity and rollback tests before landing.
