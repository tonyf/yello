# Agent swarms review checklist

The implementation and verification for every review finding are complete. Pull request CI now runs
the PostgreSQL integration suite and live-server CLI tests from a clean checkout.

## Current status

- CLI: type-check and changed-file lint pass; 106 tests pass and 3 live-server tests are skipped
- Server: type-check and changed-file lint pass; 151 tests pass and 9 database tests are skipped locally
- Web: type-check passes; 178 tests pass
- Docs: type-check and build pass; Vale reports no errors
- Diff checks: `git diff --check` and `git diff --cached --check` pass
- Bun compiler artifacts: none remain, and no matching path is tracked

## Resolved verification gaps

- [x] Authorization attempts leave no local connection or identity after approval timeout, profile
  mismatch, or capability mismatch.
- [x] A multi-role swarm operation retains the first authorized worker if a later role fails.
- [x] The live-profile filter distinguishes persistent, active ephemeral, revoked ephemeral, and expired
  ephemeral profiles in a PostgreSQL test.
- [x] Swarm-scoped chat lookup tests unrelated chats, historical membership, chats that predate
  membership, and one agent pair shared by two swarms.
- [x] PostgreSQL coverage includes concurrent additions at `MAX_SWARM_WORKERS`, enrollment racing with
  swarm ending, active-role and active-worker partial unique indexes, and an authenticated request before
  and after swarm-created worker revocation.
- [x] CI provisions and migrates a dedicated `yello_swarm_test` database, then runs the PostgreSQL suite
  with skip prevention enabled.

## Release verification

- [x] The `swarm-postgres` job passes in pull-request CI.
- [x] Pull request CI checks the committed tree from a clean checkout.
