# Session-start hook validation

Date: 2026-09-10. Implementation contract: [Session-start hook specification](session-start-hook-spec.md).

## Automated checks

- Repository lint, type checks, and production builds pass. Existing lint warnings remain.
- CLI suite: 325 passed, 3 skipped. Focused hook suite after the final fault tests: 20 passed, 155 assertions. A subsequent CLI error-routing adjustment passed all 9 command tests, 95 assertions.
- Server suite with its default worker count hit the unchanged production-startup test's 10-second process timeout; that test passed in isolation. The full rerun with `bun run --cwd packages/server test --maxWorkers=2` passed: 305 tests, 67 skipped. No timeout was changed.
- Web suite: 439 tests passed across 66 files.
- Live-server workflow: passed, 562 assertions. Command: `YELLO_E2E_S2_BIN=<local-s2-binary> bun run test:cli:e2e`. The harness owns isolated PostgreSQL/PGlite, Redis, S2 Lite, HTTP API, and human authorization fixtures.
- Hook scenarios cover concurrent startup, unchanged identity and selection revision on repeats, different native sessions, private ephemeral profile verification, inherited selector isolation, explicit unuse, and absence of chat creation, native input submission, and S2 delivery requests.
- Fault tests cover uncertain registration, bootstrap response failure, crashes before credential and selection commits, concurrent unuse, revoked credentials, unexpected approval, and cancellation during a delayed human-session request. Retries retain the original attempt and never issue a duplicate registration.
- Transport tests cover both Claude initialization orders, missing channel enablement, wrong sessions, closed owners, and a busy Codex thread. Batch tools reject valid requests with `chat_not_selected` before any write.

## Real Claude Code

Used a disposable Git project with source-installed project hooks and an isolated local Yello account/store. The real host used its normal signed-in profile. Test code did not copy host credentials or write host trust records.

The host launched the source connector as an MCP server, with an explicit native session ID, private per-instance registration, and the supported development-channel option. Both the hook and MCP process used the same registration reference. The model was instructed only to report the injected identity; it was not asked to call Yello tools.

Verified:

- The first model turn reported the exact selected handle and ready state from SessionStart context.
- Resume reused the same handle and injected ready context again.
- Two simultaneous sessions in the same checkout received distinct handles, both ready on their first model turn.
- `/compact` emitted a new SessionStart event with the original handle and ready context, confirmed in the host debug log.
- MCP transport closure removed its connection registration. No channel probe, chat message, or acknowledgment was sent.

A real startup race initially placed the MCP registration just after the hook attempted to read it. A bounded one-second wait for the registration file fixed that race without waiting for MCP initialization.

## Real Codex: remaining activation check

The signed-in Codex 0.153.4 app server launched against the same disposable project with an explicit Unix socket. Direct execution of the source hook against its exact persisted thread returned `ready`, verifying initialization and native destination checks against the real host. The hook did not submit a turn as a connectivity probe.

The project was untrusted, so Codex explicitly disabled its project configuration and hook. Its first model turn correctly had no injected Yello identity. Automatic first-turn injection, resume, compaction, and concurrent automatic startup remain unverified until the project and installed hook are reviewed through the normal host trust UI. No trust record or bypass was written by the implementation or test scripts.

A newly created thread is readable before it appears in the unarchived thread listing; direct attachment at that earlier point is rejected. The adapter's existing unarchived-thread requirement remains intact. The activation smoke test must confirm the real host's first-turn lifecycle ordering.

Do not treat the direct Codex attachment check as evidence that automatic hooks have passed. Native connector packaging is still an explicit host integration prerequisite for both hosts.
