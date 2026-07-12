# Plan 005: Separate owner-only organization UI permissions

> **Executor instructions**: Follow each step and update plan 005 in `advisor-plans/README.md`. This is a presentation
> authorization fix; server authorization remains authoritative.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/web/src/routes/dashboard/organizations/'$slug'.tsx packages/web/src/routes/dashboard/organizations/'$slug'.test.tsx packages/server/src/lib/organization-access.ts packages/server/src/api/agent-ownership.ts`
> Stop if organization role semantics or the component boundaries changed.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

The web dashboard treats `canManage` as permission for every organization action. On the server, admins can manage many
resources but only owners can delete the organization, remove/alter owners, or grant the owner role. Showing those
controls to admins is misleading and has already caused authorization churn. The UI needs an explicit owner fact wherever
an action is owner-only.

## Current state

- `/api/users/me/scopes` organization rows include `role` and `canManage`; `canManage` means organization admin-or-owner,
  not owner.
- `packages/web/src/routes/dashboard/organizations/$slug.tsx` passes only `canManage` into `OrgMembersCard` and
  `OrgDangerZone`.
- The members card renders a remove action for every row when `canManage` is true.
- The danger zone is shown to admins and its fallback copy incorrectly implies admins can delete.
- Server policy in `packages/server/src/lib/organization-access.ts` reserves organization deletion and owner-role
  operations for owners. Do not change that policy in this plan.
- Existing route tests in `$slug.test.tsx` already exercise role options and are the required test home.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Focused tests | `cd packages/web && bunx vitest run 'src/routes/dashboard/organizations/$slug.test.tsx'` | exit 0 |
| Web typecheck | `bun run --cwd packages/web typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci 'packages/web/src/routes/dashboard/organizations/$slug.tsx' 'packages/web/src/routes/dashboard/organizations/$slug.test.tsx'` | exit 0 |

## Scope

**In scope**:
- `packages/web/src/routes/dashboard/organizations/$slug.tsx`
- `packages/web/src/routes/dashboard/organizations/$slug.test.tsx`

**Out of scope**:
- Server authorization or API response changes.
- Renaming `canManage` globally.
- Redesigning the organization dashboard.
- Allowing admins to invite owners; the existing invitation role filter must remain owner-only.

## Git workflow

- Work on the current PR branch.
- One commit: `fix(web): distinguish organization owner actions`.
- Do not push unless instructed.

## Steps

### Step 1: Add owner/admin behavior tests

Extend `$slug.test.tsx` with explicit owner and admin scope fixtures. Assert:

- owner sees the danger-zone delete control;
- admin does not and sees accurate owner-only copy if a read-only danger section remains;
- admin cannot remove an owner row or change an owner's role;
- owner can operate on eligible owner rows, subject to existing Better Auth safeguards;
- owner invitation role remains absent for admins and present for owners.

Use accessible roles/text rather than implementation-specific class assertions.

**Verify**: focused tests expose at least the current admin danger/remove failures before implementation.

### Step 2: Derive and pass an explicit owner fact

At the route page, derive `isOwner` from the organization scope's normalized role using the existing organization-role
helper (roles may be comma-separated). Pass `isOwner` separately from `canManage` to `OrgMembersCard` and
`OrgDangerZone`. Keep `canManage` for actions the server grants to admins.

**Verify**: web typecheck exits 0 and no component infers ownership from `canManage`.

### Step 3: Gate each owner-only control

Use `isOwner` for organization deletion, owner removal, owner role mutation, and any control that can grant owner. Preserve
admin controls for ordinary member/admin management. Replace copy such as “organization admins can delete” with
“Only organization owners can delete this organization.” Do not rely on disabled buttons as the security boundary.

**Verify**: focused tests pass for owner/admin matrices.

### Step 4: Run branch gates

Run web typecheck, touched Biome, and full validation.

**Verify**: every command exits 0.

## Test plan

- Owner sees organization deletion; admin/member do not.
- Admin cannot remove or demote an owner.
- Owner can manage eligible rows.
- Admin retains ordinary member/admin management controls.
- Owner-role invitation option appears only for owner.
- Comma-separated role strings still identify owners correctly.

## Done criteria

- [ ] No owner-only UI action is gated solely by `canManage`.
- [ ] Admin and owner component behavior is covered by route tests.
- [ ] Server/API contracts are unchanged.
- [ ] Focused tests, typecheck, lint, and full validation exit 0.
- [ ] Only the two in-scope files and plan index changed.
- [ ] Plan 005 is marked DONE.

## STOP conditions

- The scope response no longer includes a role string.
- Server policy now intentionally permits admins to perform any target owner-only action.
- Testing requires weakening the server-backed role semantics.
- A fix requires a broad dashboard refactor or files outside scope.
- A verification fails twice.

## Maintenance notes

`canManage` means admin-or-owner. Review every new organization control against server policy and pass a narrower fact
(`isOwner`, a specific permission, or a server-provided capability) when needed.
