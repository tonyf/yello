# Plan 003: Make auth-schema generation reproducible

> **Executor instructions**: Execute this only after plan 002 is DONE. Follow every gate; do not replace checked-in
> lifecycle edits with whatever `latest` happens to generate. Update plan 003 in `advisor-plans/README.md` when complete.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/server/package.json packages/server/src/db/auth-schema.ts packages/server/src/lib/auth.ts packages/server/scripts packages/server/tests .github/workflows/ci.yml bun.lock`
> Expected drift from completed plan 002 is acceptable only in its declared files. Stop if auth configuration or generated
> schema differs semantically from the current-state description.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: HIGH
- **Depends on**: `advisor-plans/002-delete-agent-auth-graphs.md`
- **Category**: dx
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

The repository calls `@better-auth/cli@latest` to regenerate a file that contains documented manual FK/index repairs.
That command is nondeterministic and can silently erase lifecycle guarantees. Generation must use a pinned dependency,
apply narrowly validated deterministic transformations, and offer a CI drift check that fails without rewriting source.

## Current state

- `packages/server/package.json` currently defines:

  ```json
  "db:auth": "bunx @better-auth/cli@latest generate --output src/db/auth-schema.ts --config src/lib/auth.ts --yes"
  ```

- `packages/server/src/db/auth-schema.ts` says it is generated and also contains comments such as
  `Re-apply after running db:auth: Better Auth generates CASCADE here; SET NULL preserves audit history.`
- Other manual repairs cover device-code FKs/indexes and Agent Auth references to Yello users. These are security and
  lifecycle invariants, not formatting preferences.
- `.github/workflows/ci.yml` runs install, typecheck/tests, and Biome but does not regenerate or compare auth schema.
- `CLAUDE.md` tells contributors not to hand-edit `auth-schema.ts`; the new workflow must make that instruction true.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Generator tests | `cd packages/server && bunx vitest run tests/lib/auth-schema-generation.test.ts` | exit 0 |
| Write generation | `bun run --cwd packages/server db:auth` | exit 0; canonical file produced |
| Drift check | `bun run --cwd packages/server db:auth:check` | exit 0; reports no drift and changes no files |
| Full validation | `bun run validate` | exit 0 |
| Lint | `bunx biome ci packages/server/scripts packages/server/tests/lib/auth-schema-generation.test.ts packages/server/src/db/auth-schema.ts` | exit 0 |

## Scope

**In scope**:
- `packages/server/package.json`
- `packages/server/scripts/generate-auth-schema.ts` (create)
- A small pure transformation module under `packages/server/scripts/` if needed
- `packages/server/tests/lib/auth-schema-generation.test.ts` (create)
- `packages/server/src/db/auth-schema.ts`
- `.github/workflows/ci.yml`
- `CLAUDE.md` and `AGENTS.md` only to update generation instructions

**Out of scope**:
- Changing Better Auth configuration or public auth behavior.
- Editing `node_modules`.
- Broad reformatting of the generated schema.
- `bun.lock`; the isolated exact bunx invocation must not change the workspace lockfile.
- Use of an unpinned `latest` package or a locally hoisted CLI dependency. The existing `bunx` execution model is retained,
  but the version must be exact because Better Auth has no CLI release aligned with runtime 1.6.x.
- Database backfills or upgrade migrations.

## Git workflow

- Work on the current PR branch after plan 002.
- Prefer two logical commits only if needed: generator/test machinery, then regenerated artifact/CI; otherwise one commit.
- Suggested message: `build(server): make auth schema generation deterministic`.
- Do not push unless instructed.

## Steps

### Step 1: Pin the isolated generator invocation

Use `bunx --bun @better-auth/cli@1.4.21` from the wrapper, with an isolated temporary working/output directory and the
project config passed as an absolute path. Do not install the CLI as a workspace devDependency: Bun hoists the runtime
1.6 core into CLI 1.4 and breaks the CLI's private imports. Do not use a caret, tilde, or tag. Confirm this exact isolated
invocation exposes the generate command and succeeds against the current config.

**Verify**: raw generation to a temporary output exits 0; `rg '@better-auth/cli@latest' . --glob '!advisor-plans/**'`
returns no matches; `git diff -- bun.lock` is empty.

### Step 2: Build a validated generation wrapper

Create `packages/server/scripts/generate-auth-schema.ts`. It must:

1. Run the exact isolated `bunx --bun @better-auth/cli@1.4.21` command into a temporary file, never directly over the
   checked-in schema. The process boundary must be injectable so unit tests do not require network access.
2. Validate unique anchors and expected occurrence counts before transforming anything.
3. Apply only the documented lifecycle repairs: required `SET NULL` user-reference FKs, device-code FK/index behavior,
   and any other manual invariant explicitly present in the checked-in file at plan start.
4. Format deterministically with the repository's Biome configuration.
5. In write mode, atomically replace `src/db/auth-schema.ts`; in `--check` mode, byte-compare and exit nonzero on drift
   without modifying tracked files.
6. Remove stale “manually re-apply” comments and replace them with a generated-header pointer to the wrapper.

Extract transformation logic into an importable pure function if that makes unit testing possible. Never continue after
a missing/duplicate anchor.

**Verify**: unit tests cover successful transformation and failures for missing and duplicate anchors.

### Step 3: Wire package commands and regenerate

Make `db:auth` call the wrapper in write mode and add `db:auth:check` for check mode. Run write generation once, inspect
the diff, and confirm every prior FK/index invariant remains. A second write run must produce an identical file.

**Verify**:

```sh
bun run --cwd packages/server db:auth
git diff -- packages/server/src/db/auth-schema.ts
bun run --cwd packages/server db:auth
bun run --cwd packages/server db:auth:check
```

Expected: the second run is idempotent; check mode exits 0; no lifecycle FK/index is lost.

### Step 4: Add a CI drift gate and update contributor docs

Add `db:auth:check` after dependency installation and before broad tests in `.github/workflows/ci.yml`. Update `CLAUDE.md`
and `AGENTS.md` to say generated changes must go through `db:auth`, and CI enforces drift. Keep instructions concise.

**Verify**: `rg -n 'db:auth:check' .github/workflows/ci.yml packages/server/package.json CLAUDE.md AGENTS.md` finds the
command in all intended workflow/documentation locations.

### Step 5: Run all gates

Run generator tests, check mode, lint, and full validation. Then run `git status --short` twice around check mode to prove
the check does not mutate files.

**Verify**: every command in the table exits 0 and the two status outputs are identical.

## Test plan

- Pure transform preserves every required lifecycle FK/index.
- Missing anchor fails closed with a useful message.
- Duplicate anchor fails closed.
- Write mode is idempotent.
- Check mode succeeds on canonical output, fails on a temporary altered copy, and does not rewrite tracked source.
- Full repository validation passes with the pinned dependency.

## Done criteria

- [ ] No use of `@latest` remains for auth schema generation.
- [ ] `db:auth` is deterministic and idempotent.
- [ ] `db:auth:check` is non-mutating and enforced in CI.
- [ ] All prior manual FK/index invariants are produced automatically.
- [ ] Generator tests, lint, and `bun run validate` exit 0.
- [ ] Only in-scope files and the plan index changed.
- [ ] Plan 003 is marked DONE.

## STOP conditions

- The exact isolated `bunx --bun @better-auth/cli@1.4.21` invocation cannot generate against the current config.
- The CLI output varies across two runs with the same lockfile/environment.
- A required repair cannot be identified by a unique structural anchor.
- The generator requires secrets or a live database.
- The completed plan 002 changed lifecycle assumptions not represented here.
- A gate fails twice after a reasonable correction.

## Maintenance notes

When Better Auth or Agent Auth is upgraded, update the pinned CLI and transformation fixtures in the same PR. A changed
anchor should intentionally stop generation and force review; weakening anchor validation defeats this plan.
