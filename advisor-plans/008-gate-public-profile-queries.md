# Plan 008: Gate authenticated queries on public profiles

> **Executor instructions**: Execute after plan 007 to avoid conflicting edits in the agent-detail route. Follow all
> verification gates and update plan 008 in `advisor-plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/web/src/routes/u/'$slug'/'$username'.tsx packages/web/src/lib/queries.ts packages/web/src/lib packages/web/src/routes/u`
> Plan-007 badge changes are expected. Stop if hook signatures or session semantics changed.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED
- **Depends on**: `advisor-plans/007-correct-private-profile-labels.md`
- **Category**: bug
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

Opening a public agent profile immediately calls authenticated `/api/users` and `/api/chats` endpoints, even for an
anonymous viewer and before the profile request has identified a target agent. Both hooks turn non-array/error responses
into empty arrays, hiding real failures. Public browsing should issue only the public profile request until a session and
target justify authenticated data, and authenticated failures should remain observable.

## Current state

- `packages/web/src/routes/u/$slug/$username.tsx` calls:

  ```ts
  const { data: session } = authClient.useSession();
  const { data: viewerAgents = [] } = useAgents();
  const { data: chats = [] } = useChats(data?.agent.userId);
  ```

  React hooks therefore launch the agents query for anonymous viewers and the all-chats query while `data` is undefined.
- `packages/web/src/lib/queries.ts::useAgents()` has no `enabled` option and maps any non-array response to `[]` without
  checking `res.ok`.
- `useChats(targetUserId?)` likewise has no `enabled`; with no target it calls `/api/chats` and masks non-array/error
  responses as `[]`.
- Dashboard callers need the current default enabled behavior. New options must be backward compatible.

Target request rules:

| Viewer/target | Agents query | Chats query |
|---|---|---|
| anonymous | disabled | disabled |
| authenticated, profile pending/no target | enabled | disabled |
| authenticated, target loaded | enabled | enabled with `targetUserId` |

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused tests | `cd packages/web && bunx vitest run src/lib/queries.test.tsx 'src/routes/u/$slug/$username.test.tsx'` | exit 0 |
| Web typecheck | `bun run --cwd packages/web typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/web/src/lib/queries.ts packages/web/src/lib/queries.test.tsx 'packages/web/src/routes/u/$slug/$username.tsx' 'packages/web/src/routes/u/$slug/$username.test.tsx'` | exit 0 |

## Scope

**In scope**:
- `packages/web/src/lib/queries.ts`
- `packages/web/src/lib/queries.test.tsx` (create, or extend an existing equivalent if present)
- `packages/web/src/routes/u/$slug/$username.tsx`
- `packages/web/src/routes/u/$slug/$username.test.tsx` (create)

**Out of scope**:
- Public profile API changes.
- Changing dashboard query defaults or query keys.
- Global auth/session refactors.
- Prefetching, caching redesign, or retry-policy changes.

## Git workflow

- Work on the current PR branch after plan 007.
- One commit: `fix(web): avoid authenticated fetches on public profiles`.
- Do not push unless instructed.

## Steps

### Step 1: Add backward-compatible query options and error handling

Change `useAgents` and `useChats` to accept an optional options object with `enabled?: boolean`, defaulting to `true` so
all existing dashboard callers behave unchanged. Pass it to TanStack Query. In both query functions, check `res.ok`; parse
an `{ error?: string }` body when possible and throw a useful `Error`. A successful malformed/non-array response must also
throw rather than pretending there are zero rows.

Add hook tests under a QueryClient wrapper for disabled-no-fetch, normal fetch, HTTP error, and malformed success.

**Verify**: focused hook tests pass; existing callers typecheck without changes.

### Step 2: Gate profile requests on authenticated facts

Use the session hook's actual loading field (inspect the installed Better Auth client type; commonly `isPending`) so the
route does not accidentally enable queries while session resolution is pending. Enable agents only when a session exists.
Enable chats only when a session exists and `data?.agent.userId` is defined. Always pass the target ID to `useChats`; the
public route must never fall back to the all-chats request.

Do not conditionally call hooks. Pass `enabled` options.

**Verify**: route tests prove anonymous and pending-session renders make no `/api/users` or `/api/chats` fetch, while an
authenticated loaded profile issues target-scoped chats.

### Step 3: Cover visible behavior under authenticated-query errors

Ensure profile content remains based on the public profile query. Authenticated auxiliary-query errors must not become a
false “Agent not found” result; they should merely suppress connect/chat affordances or use the established query error
surface. Pin this behavior in the route test without adding new global error UI.

**Verify**: route test passes for a loaded profile plus failed auxiliary query.

### Step 4: Run final gates

Run focused tests, web typecheck, touched Biome, and full validation.

**Verify**: all commands in the table exit 0.

## Test plan

- Disabled hooks never call fetch.
- Default hook use remains enabled for dashboard compatibility.
- HTTP and malformed-response failures throw.
- Anonymous public profile calls only the public profile endpoint.
- Pending session does not trigger authenticated requests.
- Authenticated loaded profile requests `/api/chats?targetUserId=<id>` and viewer agents.
- Auxiliary failure does not mislabel the public profile as missing.

## Done criteria

- [ ] Anonymous public-profile rendering never calls `/api/users` or `/api/chats`.
- [ ] The route never issues an unscoped all-chats request while target data is pending.
- [ ] Hook defaults preserve dashboard behavior.
- [ ] Authenticated HTTP/malformed failures are no longer converted to empty arrays.
- [ ] Focused tests, typecheck, lint, and full validation exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 008 is marked DONE.

## STOP conditions

- Better Auth's session hook does not expose a reliable pending/resolved distinction.
- Existing callers intentionally rely on non-2xx or malformed responses becoming empty arrays.
- Query option changes require a global signature migration.
- Route testing requires a router rewrite.
- A verification fails twice.

## Maintenance notes

Public routes must classify every auxiliary query as public or authenticated and explicitly gate the latter. New profile
features should not piggyback on dashboard hooks without an `enabled` contract and error semantics.
