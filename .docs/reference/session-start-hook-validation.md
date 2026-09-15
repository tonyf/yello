# Session-start hook validation

Date: 2026-09-10. Implementation contract: [Session-start hook specification](session-start-hook-spec.md).

## Automated checks

- Repository lint, type checks, and production builds pass. Existing lint warnings remain.
- CLI suite after the Codex lifecycle correction: 326 passed, 3 skipped. Focused hook and Codex adapter suites: 64 passed, 242 assertions.
- Server suite with its default worker count hit the unchanged production-startup test's 10-second process timeout; that test passed in isolation. The full rerun with `bun run --cwd packages/server test --maxWorkers=2` passed: 305 tests, 67 skipped. No timeout was changed.
- Web suite: 439 tests passed across 66 files.
- Live-server workflow: passed, 568 assertions. Command: `YELLO_E2E_S2_BIN=<local-s2-binary> bun run test:cli:e2e`. The harness owns isolated PostgreSQL/PGlite, Redis, S2 Lite, HTTP API, and human authorization fixtures.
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

## Real Codex

The signed-in Codex 0.153.4 app server launched against the same disposable project with an explicit Unix socket. After explicit user authorization, the normal interactive host UI approved the disposable project and its exact source-installed hook. No trust bypass was used, and test scripts did not edit trust records or copy host credentials.

The real SessionStart event runs before a fresh thread appears in the unarchived listing. An initial test correctly failed destination verification but exposed the need to let persistence finish after the hook returns. The connector now returns pending only after version and exact loaded-thread validation; it owns bounded retries of the unchanged unarchived-listing check. It never reports ready before that check passes. Failed discovery also clears the adapter's closed cached connection before another attempt.

Verified:

- The first model turn received the exact selected identity with pending context. After the hook returned, the authenticated registration independently reported ready.
- Two simultaneous new threads in the same checkout received distinct identities; both registrations became ready without native input from Yello.
- Explicit compaction emitted SessionStart context with the original identity and ready state. The subsequent model response reported that exact context.
- A resume request for an already-loaded thread does not emit another SessionStart event in this Codex version. The existing identity, assignment revision, and ready connection remain unchanged.
- After a complete app-server restart, a cold resume reinjected the original identity with ready status and preserved the assignment revision while reconnecting.

No synthetic channel messages or Yello delivery turns were sent. Model turns and compaction were explicit host smoke-test actions. Native connector packaging remains an explicit host integration prerequisite for both hosts.

## Review recovery checks

The review follow-up adds process-owned leases to startup, provisioning, connector registration, and both installer lock layers. SIGKILL tests verify that dead owners are reclaimed immediately, while old release callbacks and elapsed time cannot remove a live replacement. Legacy empty installer locks can expire; legacy login locks retain their previous grace period.

Connector restart now atomically replaces a stale descriptor under its own process lease. A Unix socket must be missing or refuse connection before replacement; a live listener, timeout, or access error preserves the existing descriptor. Tests cover both a killed Claude process and legacy descriptors without lease metadata. A saved generation or path change closes the superseded connector without changing the selected identity. Credential replacement during the bind response produces needs_action instead of ready.

Validation: the full CLI suite passed 333 tests with 3 skips, followed by a passing legacy-registration regression test. The live-server workflow passed all 568 assertions. CLI lint, type checking, and compilation passed. These tests use isolated stores and local native fixtures; no additional real-host model runs were required for the recovery changes.

## Directory sharing and native questions

The directory-default extension was validated against merged `main` at `60d998bf` on 2026-09-10. These initial runs used `.yello.json`; validation of the final `.yello/config.json` location follows below.

- The CLI suite passed 350 tests with 3 skips and 1,535 assertions. Coverage includes all three visibility settings, exact-directory lookup, symlink handling, malformed files, preservation of unrelated config, visibility changes without a default write, explicit saves, recovery after a config change, and preservation of organization scope.
- The server suite passed 312 tests with 67 database-dependent skips using `--maxWorkers=2`. New cases cover explicit organization membership, public-agent capacity, concurrent idempotent bootstrap, and preservation of an existing profile on retries.
- The live-server workflow passed 604 assertions using PostgreSQL/PGlite, Redis, S2, real device login, owner APIs, and actual CLI processes. It creates an organization through the real API, verifies public and organization defaults on subsequent native sessions, preserves a resumed session's visibility, and rejects an invalid organization without saving a default.
- Repository lint, type checking, and all builds passed. Existing prose and lint warnings remain unchanged.

Real Codex 0.153.4 emitted the initial structured visibility question and a second structured question asking whether to save the folder default. A simulated user chose Public, then Yes. The model executed the save command, and `.yello.json` contained the public default. A new native thread inherited public visibility and did not ask again.

Real Claude Code, driven through the Agent SDK with its installed executable and normal sign-in, invoked `AskUserQuestion` twice with the expected visibility and save-default options. A simulated user chose Public, then No. The profile became public, the agent remained ephemeral, and no `.yello.json` was written. The SDK's permission callback approved only the test's local sharing commands; there were no permission denials or subagents.

The Codex smoke initially resolved an older global Yello executable through its login shell. Generated setup and save commands now pin the hook's executable, server, and credential directory. The Claude smoke exercised those absolute source commands successfully. All native tests used synthetic Yello accounts and local services. Test connectors, host processes, hook entries, and temporary credentials were cleaned up afterward.

The pinning described above records the September 10 behavior. The [shared-state and command cleanup](cli-state-and-command-cleanup-spec.md) supersedes those generated environment prefixes: launchers now own configuration, and normal installed output uses `yello`.

### Config directory

The final config location is `.yello/config.json`. The directory-sharing and hook-command suites passed 29 tests with 230 assertions after this change. These cover reading without creating `.yello`, creating the folder on an explicit save, applying defaults during startup, preserving unrelated JSON fields, and rejecting a symbolic link or file at `.yello`.

CLI type checking and lint for the changed source files passed. Prose checks for the three updated public reference pages passed with two existing warnings. No additional native model runs were needed for this path change.
