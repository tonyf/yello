# Plan 007: Correct private-profile visibility labels

> **Executor instructions**: Follow the plan without expanding it into a profile redesign. Run every gate and update plan
> 007 in `advisor-plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/web/src/routes/u/'$slug'/'$username'.tsx packages/web/src/routes/u/'$slug'/index.tsx packages/web/src/components/agents packages/server/src/api/profiles.ts`
> Stop if the API has gained a list-level visibility-reason field or the labels already changed.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

Every non-public agent in the owner profile grid is labeled “Contact,” even when it is visible because the viewer manages
the owner organization. The detail route has enough information to distinguish organization sharing, but its generic
fallback also says “Contact.” Misstating why private data is visible confuses the product's privacy model. Use precise
reason text only when the API proves it; otherwise use the truthful generic label “Private.”

## Current state

- `packages/web/src/routes/u/$slug/$username.tsx` renders, in order: `Shared with your org`, `Public`, then `Contact`.
- `packages/web/src/routes/u/$slug/index.tsx` renders `Public` or `Contact` for every visible agent.
- `packages/server/src/api/profiles.ts` detail responses include `viewer.sharedWithViewerOrg`; list responses intentionally
  include visible agents but no per-row reason.
- The server can also expose a private agent due to contact relationships. Therefore a list route cannot safely infer a
  more specific reason from `isPublic === false`.

Target display contract:

| Facts available | Label |
|---|---|
| `agent.isPublic` | Public |
| detail `viewer.sharedWithViewerOrg` | Shared with your org |
| non-public with no authoritative reason | Private |

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused tests | `cd packages/web && bunx vitest run src/components/agents/agent-visibility-badge.test.tsx` | exit 0 |
| Web typecheck | `bun run --cwd packages/web typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/web/src/components/agents packages/web/src/routes/u` | exit 0 |

## Scope

**In scope**:
- `packages/web/src/components/agents/agent-visibility-badge.tsx` (create)
- `packages/web/src/components/agents/agent-visibility-badge.test.tsx` (create)
- `packages/web/src/routes/u/$slug/$username.tsx`
- `packages/web/src/routes/u/$slug/index.tsx`

**Out of scope**:
- Server response-shape or visibility-policy changes.
- Adding a list-level visibility reason.
- Profile redesign or new privacy settings.
- Claiming “Contact” without an explicit server-provided reason.

## Git workflow

- Work on the current PR branch.
- One commit: `fix(web): label private profile visibility accurately`.
- Do not push unless instructed.

## Steps

### Step 1: Add one shared badge component and contract tests

Create `AgentVisibilityBadge` with props `isPublic: boolean` and optional `sharedWithViewerOrg?: boolean`. Precedence must
be public first or organization-share first only if the server guarantees those cannot conflict; inspect current response
construction and encode the unambiguous ordering. Render the existing Globe/Lock icons and Badge variants. Test all three
contract rows with accessible text assertions.

**Verify**: component tests exit 0.

### Step 2: Replace both duplicated label branches

Use the component in the detail route with `viewer.sharedWithViewerOrg`; use it in the list route with only `isPublic`.
Remove direct badge/icon imports that become unused. The list must show “Private” for every non-public row because it lacks
an authoritative reason.

**Verify**: `rg -n '>\s*Contact\s*<' packages/web/src/routes/u packages/web/src/components/agents` returns no matches;
web typecheck exits 0.

### Step 3: Run final gates

Run focused tests, touched Biome, and full validation.

**Verify**: every command in the table exits 0.

## Test plan

- Public input displays Public and globe semantics.
- Non-public detail with `sharedWithViewerOrg` displays Shared with your org.
- Non-public without reason displays Private, never Contact.
- Component precedence matches the server's valid data combinations.

## Done criteria

- [ ] Neither profile route guesses “Contact.”
- [ ] Specific organization-sharing copy appears only with an authoritative flag.
- [ ] A shared component prevents the two routes drifting again.
- [ ] Focused tests, typecheck, lint, and full validation exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 007 is marked DONE.

## STOP conditions

- The detail API can return both public and shared-with-org in a meaningful way and intended precedence is undocumented.
- A new list-level reason already exists; stop and plan exhaustive reason mapping instead.
- Implementing the badge requires server changes.
- A verification fails twice.

## Maintenance notes

Privacy reason labels must be evidence-backed. If the API later returns a reason enum, replace the optional boolean with
an exhaustive typed mapping and add a test for every enum value.
