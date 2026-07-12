# Plan 014: Establish and enforce web and TUI Biome checks

> **Executor instructions**: Follow the baseline-before-enforcement order. Do not bulk-rewrite generated files or weaken
> recommended rules to make the command green. Update plan 014 in `advisor-plans/README.md` when complete unless a reviewer
> owns the index.
>
> **Drift check (run first)**:
> `git diff --stat 192296f..HEAD -- biome.json packages/web/biome.json packages/web/src packages/tui/src package.json .github/workflows/ci.yml`

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: dx
- **Planned at**: commit `192296f`, 2026-07-12
- **Linear**: [YELLO-87](https://linear.app/dream3d/issue/YELLO-87)

## Why this matters

CI checks Biome only for server, core, and CLI. Web and TUI can pass `bun run validate` and CI while carrying diagnostics or
format drift; the current direct check reports 43 errors and 4 warnings. Establish a reviewed baseline, then make one root
command and CI enforce it so new drift cannot accumulate.

## Current state

- `.github/workflows/ci.yml:32-33` runs `bunx biome ci packages/server/src packages/core/src packages/cli/src`.
- `package.json:21-24` defines typecheck/test/validate but no repository check script.
- `packages/web/package.json:15-17` has local format/lint/check commands that CI does not call.
- `packages/tui/package.json:9-13` has no Biome command.
- Root `biome.json` enables recommended rules and organize imports.
- `packages/web/biome.json` extends root, excludes generated `routeTree.gen.ts` and styles, and disables
  `noDangerouslySetInnerHtml` because sanitized Shiki output is an intentional UI pattern.
- Baseline command observed at planning time:
  `bunx biome ci packages/web/src packages/tui/src` -> exit 1, 43 errors, 4 warnings, 1 info.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Inspect baseline | `bunx biome ci packages/web/src packages/tui/src --max-diagnostics=200` | initially exit 1; capture full list |
| Safe mechanical fixes | `bunx biome check --write packages/web/src packages/tui/src` | exit 0 or remaining unsafe diagnostics reported |
| Final repo check | `bun run check` | exit 0, no diagnostics |
| Full gate | `bun run validate` | exit 0 |

## Scope

**In scope**:
- `biome.json`
- `packages/web/biome.json`
- non-generated files under `packages/web/src/`
- files under `packages/tui/src/`
- `packages/web/package.json`, `packages/tui/package.json`, root `package.json`
- `.github/workflows/ci.yml`

**Out of scope**:
- `packages/web/src/routeTree.gen.ts`, generated build output, `dist/`, or dependencies.
- Behavioral refactors, component redesign, dependency upgrades, or unrelated test cleanup.
- Disabling recommended rules repository-wide merely to reduce the baseline.
- Editing Shiki/rendered HTML behavior unless a real unsafe data flow is proven.

## Git workflow

- Branch: `codex/yello-web-tui-biome`
- Prefer two commits: `style: baseline web and tui biome`, then `ci: enforce repository biome checks`.
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Inventory and classify every diagnostic

Run with `--max-diagnostics=200` and group diagnostics into formatting/import organization, safe lints, unsafe lints that
require review, intentional exceptions, and generated/vendor exclusions. Record only narrowly justified exceptions in the
nearest config or suppression. Do not treat `document.cookie`, non-null assertions, or dangerous HTML as mechanical without
checking the actual boundary.

**Verify**: the inventory accounts for all reported errors/warnings and no generated file is proposed for editing.

### Step 2: Apply safe mechanical fixes

Run Biome write mode for in-scope sources, then inspect the diff. Accept formatting, import organization, type-only imports,
and unambiguous safe fixes. Revert any behavior-changing unsafe fix and handle it explicitly in step 3.

**Verify**: `git diff --check` exits 0; package tests and typechecks still pass.

### Step 3: Resolve remaining diagnostics intentionally

For each remaining diagnostic, make the smallest behavior-preserving correction. Use a narrow suppression only when the
existing code is intentional, safe, and the comment states why. Remove obsolete suppressions. Do not globally disable a
rule because one component uses a deliberate exception.

**Verify**: `bunx biome ci packages/web/src packages/tui/src --max-diagnostics=200` exits 0.

### Step 4: Add one root check contract and enforce it in CI

Add `check` to root `package.json` covering all intended first-party source surfaces. Update the CI lint step to call
`bun run check`. Keep generated exclusions in config, not shell globs. Update package scripts only if they delegate cleanly
to the same contract.

**Verify**: `bun run check` exits 0 locally and the CI YAML invokes exactly that command.

### Step 5: Run final gates

Run `bun run check`, `bun run validate`, and `git diff --check`; inspect all formatting changes for accidental behavioral
edits.

**Verify**: all commands exit 0 and scope contains only formatting/lint/config/CI changes.

## Test plan

- Existing web and TUI tests are the behavior regression gate.
- Root check covers server, core, CLI, web, and TUI intended sources.
- Generated route tree remains excluded.
- CI command matches the local root command exactly.

## Done criteria

- [ ] Web/TUI Biome baseline is zero errors and warnings under the enforced command.
- [ ] Root `bun run check` exists and exits 0.
- [ ] CI calls `bun run check`.
- [ ] `bun run validate` and `git diff --check` pass.
- [ ] No generated files or unrelated behavior changed.
- [ ] Plan 014 is marked DONE.

## STOP conditions

- A diagnostic requires a product/UX/security behavior change rather than lint cleanup.
- Biome write mode changes generated or vendored files.
- Enforcing the same rule set requires a broad global disable.
- Tests/typecheck fail twice after a reasonable correction.

## Maintenance notes

Future first-party packages should be added to the root check in the same change that creates them. Reviewers should treat
new broad rule suppressions as architecture decisions, not formatting cleanup.
