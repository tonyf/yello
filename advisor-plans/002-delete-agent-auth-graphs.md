# Plan 002: Delete Agent Auth graphs with Yello agents

> **Executor instructions**: Follow every step and verification gate. Stop on any STOP condition; do not choose new
> lifecycle semantics yourself. When done, update plan 002 in `advisor-plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 91b17d2..HEAD -- packages/server/src/db/schema.ts packages/server/src/db/auth-schema.ts packages/server/drizzle/0000_initial.sql packages/server/tests/migrations/agent-ownership.test.ts packages/server/src/api/users.ts docs/users-api.md docs/agent-runtimes-api.md`
> If current deletion or FK behavior differs from the excerpts below, stop and report.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: HIGH
- **Depends on**: none
- **Category**: migration
- **Planned at**: commit `91b17d2`, 2026-07-11

## Why this matters

Deleting a Yello agent removes its runtime-link row but leaves the corresponding Agent Auth agent, grants, approval
requests, and possibly host row. Owner-deletion triggers therefore leave live-looking authorization records detached
from Yello ownership. The fresh baseline should atomically delete the Agent Auth graph whenever its Yello agent is
deleted, while preserving a host that is shared by another Agent Auth agent.

## Current state

- `packages/server/src/db/schema.ts` defines `agent_runtime_link.yelloAgentUserId` with `onDelete: "cascade"`; its
  `authAgentId` and `authHostId` are text identifiers without database FKs.
- `packages/server/src/db/auth-schema.ts` defines Agent Auth `agent`; its grants and approval requests cascade when the
  Agent Auth agent row is deleted. The host-to-agent relation allows one host to own multiple agents.
- `packages/server/src/api/users.ts` directly deletes a Yello agent user and then its search document; it does not delete
  the Agent Auth agent graph.
- The baseline migration already contains custom PL/pgSQL invariants for personal-owner and organization-owner deletion.
  This plan must extend the fresh baseline, not add an upgrade/backfill migration.
- `packages/server/tests/migrations/agent-ownership.test.ts` boots the baseline in PGlite and is the required home for
  deletion-invariant tests.
- `docs/users-api.md` already promises that owner deletion cascades owned agents, runtimes, and grants. Make the database
  behavior match that promise.

Target lifecycle invariant:

1. Before a Yello `user` row with role `agent` disappears, find its linked Agent Auth agent and host IDs.
2. Delete linked Agent Auth `agent` rows; existing FKs cascade their grants and approval requests.
3. Delete candidate `agent_host` rows only if no remaining Agent Auth agent references them.
4. Allow normal deletion of the Yello user; its runtime-link row then cascades.
5. The whole operation is one PostgreSQL statement/transaction and therefore also applies to owner-triggered cascades.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Migration tests | `cd packages/server && bunx vitest run tests/migrations/agent-ownership.test.ts` | exit 0; all invariant tests pass |
| Schema drift | `bun run db:generate` | exit 0 and creates no new migration/drift |
| Server typecheck | `bun run --cwd packages/server typecheck` | exit 0 |
| Full validation | `bun run validate` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/db packages/server/tests/migrations/agent-ownership.test.ts` | exit 0 |

## Scope

**In scope**:
- `packages/server/drizzle/0000_initial.sql`
- `packages/server/tests/migrations/agent-ownership.test.ts`
- `docs/users-api.md`
- `docs/agent-runtimes-api.md`
- Migration metadata only if the repository's drift check proves it must change.

**Out of scope**:
- Backfills or compatibility with a previously migrated database.
- Search-index reconciliation after deletion.
- Changing Agent Auth's user-reference `SET NULL` policy.
- Deleting a shared host that still owns another Agent Auth agent.
- Adding an automatic destructive database-reset command.

## Git workflow

- Work on the current PR branch and preserve the single `0000_initial.sql` fresh baseline.
- Use one commit, e.g. `fix(db): cascade agent deletion through runtime auth graph`.
- Do not push unless instructed.

## Steps

### Step 1: Add failing full-graph deletion tests

Extend `agent-ownership.test.ts` with fixtures containing a Yello agent, runtime link, Agent Auth host, Agent Auth agent,
grant, and approval request. Cover direct agent deletion, personal-owner deletion, and organization-owner deletion. Add a
shared-host case with two Agent Auth agents and assert deletion of one Yello agent preserves the host and the unrelated
graph. Assert all affected tables, not only `agent_runtime_link`.

**Verify**: run the migration test. New graph-cleanup assertions must fail against the current baseline while existing
ownership and handle tests pass.

### Step 2: Add one baseline trigger for agent-user deletion

Append a clearly named PL/pgSQL trigger function and `BEFORE DELETE ON "user"` trigger to `0000_initial.sql`. The
function must operate only when `OLD.role = 'agent'`, delete Agent Auth agents selected through `agent_runtime_link`, and
delete candidate hosts only after their agents are removed and only when no remaining agent references the host. Use
set-based SQL; do not add wrapper detection, backfills, or upgrade locks.

Order the trigger safely with the existing owner-deletion triggers. PostgreSQL fires same-timing triggers by name, so
use names/comments that make the intended sequence explicit and let recursive agent deletes invoke graph cleanup.

**Verify**: `cd packages/server && bunx vitest run tests/migrations/agent-ownership.test.ts` → all direct, personal-owner,
organization-owner, and shared-host cases pass.

### Step 3: Confirm the baseline remains canonical

Ensure the migration directory still contains exactly one SQL migration, one snapshot, and one journal entry. Run schema
generation and confirm no `0001` file or schema drift is produced. Custom trigger SQL may be intentionally outside the
Drizzle snapshot; document that fact in a nearby SQL comment and test it behaviorally.

**Verify**:

```sh
find packages/server/drizzle -maxdepth 1 -name '*.sql' | wc -l
find packages/server/drizzle/meta -maxdepth 1 -name '*_snapshot.json' | wc -l
git status --short packages/server/drizzle
```

Expected: counts are `1` and `1`; no generated `0001` or unrelated metadata churn.

### Step 4: Align lifecycle documentation and run gates

Document direct and owner-driven runtime graph deletion, including shared-host preservation. Run all commands in the
table.

**Verify**: focused migration tests, drift check, typecheck, lint, and full validation all exit 0.

## Test plan

- Direct Yello agent deletion removes link, Agent Auth agent, grants, approvals, and an orphan host.
- Personal owner deletion removes all owned agents and each complete runtime graph atomically.
- Organization deletion does the same.
- A shared host remains with its unrelated Agent Auth agent and authorization records.
- A transaction deliberately failed after deletion rolls back the entire graph deletion.
- Non-agent user deletion does not invoke Agent Auth cleanup.

## Done criteria

- [ ] Full Agent Auth graphs disappear on direct, personal-owner, and organization-owner agent deletion.
- [ ] Shared hosts and unrelated graphs survive.
- [ ] Rollback is atomic.
- [ ] The migration directory still has one SQL migration and one snapshot.
- [ ] `bun run db:generate` creates no drift.
- [ ] Focused tests, typecheck, Biome, and `bun run validate` exit 0.
- [ ] Only in-scope files plus the plan index are modified.
- [ ] Plan 002 is marked DONE.

## STOP conditions

- Agent Auth permits an agent without a host, or host deletion has external semantics not represented in this database.
- Current schemas no longer cascade grants/approval requests from Agent Auth agent deletion.
- PGlite cannot execute the required PostgreSQL trigger behavior used by the baseline suite.
- Correctness requires an upgrade/backfill path for an existing database.
- Trigger ordering would delete the runtime link before its Agent Auth IDs can be read.
- A verification fails twice after a reasonable correction.

## Maintenance notes

The runtime link is the cross-schema ownership bridge. Any future runtime table must either cascade from Agent Auth
`agent` or be added to this deletion invariant and its full-graph tests. Review the trigger whenever Agent Auth changes
table names or FK behavior.
