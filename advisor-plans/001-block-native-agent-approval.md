# Plan 001: Block direct native Agent Auth approval

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected
> result before moving on. If a STOP condition occurs, stop and report; do not improvise. When done, update plan 001 in
> `advisor-plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/server/src/api/auth.ts packages/server/src/lib/agent-runtimes.ts packages/server/tests/api/auth-device-policy.test.ts docs/auth-api.md docs/agent-runtimes-api.md`
> If an in-scope file changed, compare the excerpts below with live code. Any semantic mismatch is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: HIGH
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

Yello's `/api/agent-runtimes/:id/approve` endpoint establishes durable ownership intent before activating an Agent Auth
runtime. The mounted Agent Auth handler also exposes its native `/agent/approve-capability` endpoint to any signed-in
human; calling it directly skips Yello's ownership/link orchestration. The public router must make the Yello endpoint the
only approval path while preserving the native registration, code, session, and token endpoints used by runtimes.

## Current state

- `packages/server/src/api/auth.ts` mounts the Better Auth handler after protecting only device-code routes:

  ```ts
  authRoute.use("/device", requireHumanSession);
  authRoute.use("/device/approve", requireHumanSession);
  authRoute.use("/device/deny", requireHumanSession);
  authRoute.on(["POST", "GET"], "/*", (c) => auth.handler(c.req.raw));
  ```

- Agent Auth 0.4.5 registers `POST /agent/approve-capability` with session middleware. Do not modify `node_modules`; its
  presence is only evidence that the generic mount exposes the path.
- `packages/server/src/api/agent-runtimes.ts` calls the native approval through `callAuth()` only after writing Yello's
  durable link intent.
- `packages/server/src/lib/agent-runtimes.ts` implements `callAuth()` by invoking `auth.handler` directly. Therefore an
  Hono router guard can close the public URL without breaking the internal orchestration.
- `packages/server/tests/api/auth-device-policy.test.ts` is the existing mounted-router forwarding-policy test. Extend
  its pattern instead of creating a second test harness.
- Contract vocabulary: `docs/agent-runtimes-api.md` describes Yello's approve/deny endpoints as the supported lifecycle.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused tests | `cd packages/server && bunx vitest run tests/api/auth-device-policy.test.ts tests/api/agent-runtimes.test.ts` | exit 0; all tests pass |
| Server typecheck | `bun run --cwd packages/server typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/api/auth.ts packages/server/tests/api/auth-device-policy.test.ts` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/api/auth.ts`
- `packages/server/tests/api/auth-device-policy.test.ts`
- `docs/auth-api.md`
- `docs/agent-runtimes-api.md`

**Out of scope**:
- Installed Agent Auth package code.
- Runtime registration, token exchange, or capability semantics.
- The implementation of `callAuth()` or the Yello approval transaction.
- Any blanket authentication requirement for `/api/auth/agent/*`.

## Git workflow

- Work on the current PR branch; do not create a second hardening branch.
- Make one cohesive commit, e.g. `fix(server): require Yello runtime approval orchestration`.
- Do not push or update GitHub/Linear unless the operator explicitly asks.

## Steps

### Step 1: Add the regression test before changing the router

Extend `auth-device-policy.test.ts` to POST as an authenticated human to
`/api/auth/agent/approve-capability`. Assert the request is rejected locally and the mocked `auth.handler` is not called.
Keep or add a control case proving a required public Agent Auth route such as `/agent/register` is still forwarded.

**Verify**: run the focused test file before the implementation. The new rejection assertion must fail for the expected
reason (the handler is currently called), while existing tests remain green.

### Step 2: Close only the native approval URL

Add an explicit exact-path POST guard in `auth.ts` before the generic wildcard mount. Return a stable 404 response so the
native implementation is not advertised as an alternative API. Match Hono conventions already used in this package.
Do not use a prefix wildcard and do not block internal `auth.handler` calls.

**Verify**: `cd packages/server && bunx vitest run tests/api/auth-device-policy.test.ts tests/api/agent-runtimes.test.ts` →
all pass, including public-route forwarding controls and Yello approval tests.

### Step 3: Document the single supported path

Update `docs/auth-api.md` and `docs/agent-runtimes-api.md` to state that clients approve or deny runtime requests through
`/api/agent-runtimes/*`; the native approval endpoint is intentionally not exposed. Do not document internal URLs as
usable interfaces.

**Verify**: `rg -n "approve-capability|agent-runtimes" docs/auth-api.md docs/agent-runtimes-api.md` → text clearly marks
the Yello route as the public contract and the native route as unavailable.

### Step 4: Run branch gates

Run the server typecheck, touched Biome command, and `bun run validate` from the repository root.

**Verify**: every command in the table exits 0.

## Test plan

- Authenticated human direct native approval is rejected without forwarding.
- Unauthenticated direct native approval is also unavailable.
- A required public Agent Auth registration/code path still forwards.
- Existing device-route session guards still behave unchanged.
- Existing `/api/agent-runtimes/:id/approve` tests remain green.

## Done criteria

- [ ] Exact native approval POSTs never reach `auth.handler` through the public Hono router.
- [ ] Agent Auth registration/token flows remain mounted.
- [ ] Focused tests, server typecheck, touched Biome, and `bun run validate` exit 0.
- [ ] Documentation identifies one supported approval path.
- [ ] `git diff --name-only` contains only in-scope files plus `advisor-plans/README.md`.
- [ ] Plan 001 is marked DONE in `advisor-plans/README.md`.

## STOP conditions

- `callAuth()` has changed to issue an HTTP request through the Hono router.
- The installed Agent Auth path or method no longer exactly matches `/agent/approve-capability` POST.
- A runtime integration test proves a required external client calls the native approval endpoint.
- The fix appears to require blocking all Agent Auth routes.
- A verification command fails twice after a reasonable correction.

## Maintenance notes

Any Agent Auth upgrade can add or rename lifecycle endpoints. Reviewers should compare the dependency's route manifest
against the public mount whenever upgrading it, and preserve the invariant that ownership-changing approval goes through
Yello's durable orchestration.
