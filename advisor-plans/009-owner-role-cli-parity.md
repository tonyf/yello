# Plan 009: Restore owner-role parity in CLI and core

> **Executor instructions**: Follow every step. Preserve the rule that only organization owners may invite another
> owner. Update plan 009 in `advisor-plans/README.md` when complete.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/core/src/api.ts packages/cli/src/commands/orgs/invite.ts packages/cli/src/commands/orgs/helpers.ts packages/cli/src/commands/orgs/helpers.test.ts packages/cli/src/commands/commands.test.ts packages/cli/README.md docs`
> Stop if the server or web no longer supports owner-role invitations.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: MED
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

The web and Better Auth organization contract support invitations with role `owner`, restricted to existing owners. The
core API client and CLI accept only `member | admin`, so owners cannot perform the same supported operation outside the
web. Restore client parity while failing locally with a clear error when a non-owner requests an owner invitation.

## Current state

- `packages/core/src/api.ts::inviteOrganizationMember` types role as `"member" | "admin"` and forwards it to Better
  Auth's `/api/auth/organization/invite-member` endpoint.
- `packages/cli/src/commands/orgs/invite.ts` validates `--role` with `z.enum(["member", "admin"])`.
- The command already loads `/me/scopes` and resolves the target organization before sending the invitation.
- `packages/cli/src/commands/orgs/helpers.ts::resolveOrganizationScope` returns a scope containing its role string.
- Web invitation UI exposes owner only to an owner; server `creatorRole` policy is the final authorization boundary.
- Role strings can contain comma-separated Better Auth roles. Reuse the same normalization semantics used elsewhere in
  the repository instead of comparing `role === "owner"`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| CLI focused tests | `cd packages/cli && bun test src/commands/orgs/helpers.test.ts src/commands/commands.test.ts` | exit 0 |
| Core tests | `bun run --cwd packages/core test` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/core/src/api.ts packages/cli/src/commands/orgs` | exit 0 |

## Scope

**In scope**:
- `packages/core/src/api.ts`
- `packages/cli/src/commands/orgs/invite.ts`
- `packages/cli/src/commands/orgs/helpers.ts`
- `packages/cli/src/commands/orgs/helpers.test.ts`
- `packages/cli/src/commands/commands.test.ts` only if needed to assert option metadata
- `packages/cli/README.md` or the existing CLI organization command documentation

**Out of scope**:
- Server authorization or Better Auth configuration.
- Making `canManage` equivalent to owner.
- Changing web invitation UI.
- Adding new organization roles.

## Git workflow

- Work on the current PR branch.
- One commit: `fix(cli): support owner organization invitations`.
- Do not push unless instructed.

## Steps

### Step 1: Add a shared CLI owner-role predicate and tests

In `orgs/helpers.ts`, add a narrowly named predicate for whether an `OrganizationScope` contains the `owner` role. Reuse
an existing core role parser if one is exported and appropriate; otherwise split on commas, trim, and compare exact
tokens. Test owner, `owner,admin`, whitespace, admin-only, and deceptive substrings such as `coowner`.

**Verify**: helper tests exit 0.

### Step 2: Widen the typed client contract

Change `inviteOrganizationMember` role to `"member" | "admin" | "owner"`. If the repository already defines a canonical
organization-role union, use it rather than adding another duplicate. Do not widen to arbitrary `string`.

**Verify**: core tests and root typecheck exit 0.

### Step 3: Expose owner in the CLI with local preflight

Add `owner` to the Zod enum and option description. After resolving the organization scope, reject `--role owner` unless
the scope predicate proves the caller is an owner. The error should say only organization owners can invite another
owner. Do not use `canManage` for this check, and still rely on the server for final authorization/race handling.

Add command-level coverage if the command test harness supports invoking handlers without global process mutation. At a
minimum, assert enum/option acceptance plus helper rejection through an extracted pure preflight function.

**Verify**: CLI focused tests cover owner success, admin rejection, and member/admin unchanged.

### Step 4: Document and run gates

Update the CLI organization invitation docs with `--role member|admin|owner` and the owner-only rule. Run all commands in
the table.

**Verify**: focused CLI/core tests, typecheck, touched Biome, and full validation exit 0.

## Test plan

- Role parser recognizes exact/comma-separated owner tokens and rejects substrings.
- Core client accepts the owner literal at compile time.
- Owner scope may request owner invitation.
- Admin/member scope gets a local actionable error before the network mutation.
- Member and admin invitations remain unchanged.
- JSON and human CLI output still report the returned invitation role.

## Done criteria

- [ ] Core exposes a closed three-role invitation union.
- [ ] CLI accepts `--role owner` only for an owner scope.
- [ ] The preflight parses comma-separated roles safely and never uses `canManage` as owner proof.
- [ ] Existing member/admin behavior remains green.
- [ ] Focused tests, typecheck, lint, and full validation exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 009 is marked DONE.

## STOP conditions

- Server/web policy no longer supports owner invitations.
- Scope roles are no longer returned to the CLI.
- A canonical role parser exists but has different intended semantics; report rather than duplicate it.
- Command-level testing requires changing the CLI runtime architecture.
- A verification fails twice.

## Maintenance notes

Keep web, CLI, core types, and Better Auth creator-role policy aligned whenever organization roles change. Client
preflight is UX only; the server remains authoritative because membership may change between scope fetch and mutation.
