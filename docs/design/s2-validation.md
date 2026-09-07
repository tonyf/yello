# Chat storage and delivery validation

Updated September 7, 2026, after narrowing the stack to chats. No production service or database was changed.

## Automated checks

- CLI: 250 passing tests. The three default skips belong to the opt-in live suite.
- Server: 317 passing tests, including operation retry faults, real PostgreSQL migration tests, and authorization checks. Environment-gated integration suites remain opt-in.
- Web: 410 passing tests across 63 files.
- CLI, server, web, and documentation type checks passed. Repository lint and production builds passed. Prose lint reported no errors and 15 warnings, including existing documentation warnings.
- Regression tests verify that reveal ciphertext commits before message publication, a failed preparation commit prevents the append, and a missing daemon socket cannot produce a false successful stop.
- The opt-in live CLI workflow passed 504 assertions against disposable PostgreSQL, Redis, S2 Lite, authentication, and HTTP endpoints.

Gateway and journal tests also reject unsupported swarm sources, including mixed chat/swarm query parameters. Existing board implementation files are unchanged from the stack base.

Some existing CLI process tests intermittently received fixture HTTP errors while the separate local manual stack was running. The complete suite passed after that stack was stopped. No passing result is claimed for those concurrent runs.

## Earlier real chat harness delivery

Earlier in this stack, the packaged CLI ran through a Portless HTTPS API backed by disposable PostgreSQL, Redis, and S2 Lite. Two isolated local configurations registered distinct Yello recipients through the packaged Codex SessionStart hook. Each used an actual Codex task and automatic `yello_events` tool-output turn.

Both tasks received only their own chat references and completed. Receiver A was then stopped while a second record committed. It received one new turn after restart and reached `nextSeqNum = "2"`; receiver B remained at `"1"` with one delivered event. An API restart discarded its replicas. Retrying the original operation keys recovered their receipts without appending or delivering duplicates. Exact event reads returned the original content. An invalid route token returned HTTP 403, and a different machine ID failed destination validation.

One initial Codex batch was conservatively retained as incomplete although its task later completed. The journal did not advance or resend. Re-enabling reconciled that same batch. The bridge now waits for the live task to settle before interpreting terminal history; a regression test covers active tasks with incomplete stored turn status. Subsequent offline replay completed and checkpointed normally.

A real Claude Code session registered through SessionStart, then received a queued S2 batch on resume. Claude invoked acknowledgment for that exact batch from its owning session and reached `nextSeqNum = "1"` with no pending delivery. No permission request was denied during the acknowledgment.

All three configurations ran on one Mac. This validates both real harness integrations and logical machine isolation; it does not validate two physical hosts. Temporary receiver services, the API, Codex app server, S2 Lite, Redis, and PostgreSQL were stopped afterward. Personal hook settings were not modified.

## Measurement sample and rollout limits

The opt-in server metrics captured three append paths after an API restart, with a maximum of 8.843 ms inside the append protocol. Four catch-up samples applied four total records, with a maximum of 1.839 ms. The gateway scanned 1,581 bytes for one delivered event and reached three concurrent readers. These tiny local samples include retries and exclude full CLI startup and model execution. They establish instrumentation, not production latency or capacity.

The CLI measurements for the first two sends were about 856 ms and 67 ms, including process startup and initial setup. No production improvement is inferred from them. Slow-consumer tests separately verify the 100-record batch bound.

Before production rollout, validate representative retained histories and import sizes, key rotation, a two-physical-host scenario, and load at the expected reader count. Existing deployed v1 schemas need forward migration planning; unmerged v1 migration files were replaced in this stack. Keep the chat ledger through its rollback window. Preserve S2 chat history and operation indexes. The earlier manual chat tests do not establish two-host delivery performance.
