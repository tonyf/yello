# Session delivery validation

## CLI event-driven scheduling — September 11, 2026

Following `dd65da5a`, CLI discovery and session management now wait for events and actionable deadlines instead of waking every 100 ms. The connector watches registration and agent-state directories instead of reading both every 500 ms. Native readiness and startup completion wake the manager. Slow reconciliation, readiness repair, binding validation, and reconnect/retry deadlines remain active.

| Check | Observed result |
| --- | --- |
| Full CLI suite | 551 passed, 4 opt-in live-workflow wrappers skipped, zero failures; 45,535 assertions across 58 files in 120.36 seconds. |
| CLI type check, lint, formatting, compiled build | Passed. Existing lint warnings remain. The actual compiled build bundled 1,120 modules. |
| Idle discovery | After the initial snapshot, 26 seconds of controlled idle time schedule no further timers or metadata requests. A resync wakes immediately, bursts coalesce, and a signal received during traversal triggers a subsequent traversal after the 100 ms burst bound. Failed-traversal backoff remains enforced. |
| Idle manager | With 500 excluded children, advancing 28 seconds after startup makes no preference-refresh calls or automatic-admission checks. Native readiness is checked once at startup and again at the 30-second repair boundary. |
| Targeted activity and deadlines | A hint for the selected chat among 201 metadata children starts its read at the current clock time without a full child scan. Its batch seals at exactly 300 ms. Initialization retries occur at the stored deadline without another hint or snapshot. |
| Command and ACK timing | Incoming content seals while an outgoing send is held; no native presentation starts until that command settles. A candidate implementation missed this deadline and failed the new regression before correction. ACK releases capacity immediately, duplicate ACKs still append once, and the next batch keeps its own quiet-window deadline. |
| Native wakeups | Matching Codex notifications invalidate readiness; unrelated thread notifications do not. Claude initialization signals readiness. Listener removal is verified. Late Codex thread-list availability wakes the connector without requiring a status notification. Native preparation still validates readiness and authority before writing. |
| File changes and recovery | Real filesystem tests cover repeated atomic file replacements, initially absent directories, replacement directories, idle behavior, and cleanup. An atomic preference update refreshes the active manager through the watcher. Directory watches are reattached on the 30-second recovery pass. |
| Lifecycle preservation | Existing reserved-lane, FIFO, membership, backoff, capability-revocation, cancellation, uncertainty, capacity, and stale-completion regressions pass. An authoritative omission check retires its child without starting a redundant discovery traversal. Closed managers leave no controlled child deadlines or native listeners. |

These are deterministic scheduler tests and local filesystem/native-protocol fixtures, not production latency measurements. Initial work now begins immediately, so retry deadlines retain their full interval but no longer include the old 100 ms startup tick. Native model execution was not repeated for this change. Earlier live workflow results and unresolved intermittent failures remain below.

## Hono discovery streaming — September 11, 2026

Code revision: `7eec0271`. The previous route retained a listener and two timers for 60 seconds after a HEAD response. Every open stream also scheduled a 100 ms interval while idle. Both behaviors failed new regressions before the correction.

The route now uses Hono's `streamSSE()` and awaits each event write. A separate async generator coalesces bounded discovery input and authorizes each activity batch. It schedules a single 100 ms timer only when input and consumer demand are both present. HEAD returns SSE headers after authorization without opening a stream. Authorization failures are logged and request resynchronization; unexpected stream callback failures are logged locally.

| Check | Observed result |
| --- | --- |
| Full server suite | 347 passed, 68 conditional database tests skipped, zero failures in 4.36 seconds. |
| CLI discovery composition and decoder | 9 passed, zero failures, 1,069 assertions. The composition now uses Hono SSE framing between the real discovery producer and CLI decoder. |
| Cancellation and expiry | Request cancellation, body cancellation, and expiry each release listeners and timers while idle, waiting for a batching timer, authorizing, or blocked on writes. Cleanup completes before a held authorization query resolves; its late result emits no events. |
| Idle connection cost | 128 connections schedule exactly 128 expiry timers. Advancing 59 seconds schedules no further timers. At 60 seconds every connection closes and no timers remain. |
| Buffering and errors | Fast generator consumers receive 20 and 200 authorized hints without resync. The actual Hono route also delivers all 200 hints from a full burst, including duplicate input, with one authorization query and no resync. A blocked consumer receiving 10,000 distinct hints retains one resync request and recovers on the next batch. Authorization failure logs once, emits resync, and permits later input. Already canceled requests never subscribe or emit readiness. |
| CLI/server type checks, changed-file lint and formatting, commit checks | Passed. Existing CLI test non-null assertion warnings remain. |

These tests use controlled timers and Hono's real streaming helper. They establish scheduling and lifecycle behavior, not production throughput or proxy latency. Closing the stream releases the application consumer but does not cancel a database query already submitted. Native model execution was not rerun for this refinement. Earlier results and unresolved intermittent failures remain below.

## Pagination, capability revocation, and startup offers — September 11, 2026

Code revisions: `c18d682f`, `be29c2f2`, and `c0c7a9b1`, addressing review [5181701529](https://github.com/tonyf/yello/pull/165#pullrequestreview-5181701529) on `c2333b62`.

| Finding | Correction and regression evidence |
| --- | --- |
| Discovery pagination repeatedly scans the account's remaining chats | Two ordered participant queries apply the tuple bounds and row limit before their results are combined. Two matching composite indexes support both forward pages and the initial upper-bound lookup. A new test uses actual generated SQL and `EXPLAIN ANALYZE` on a migrated PostgreSQL database with 20,000 chats split evenly across both participant columns. The baseline visited 20,000 rows; the query change without its indexes visited 40,000. With the migration applied, first, middle, and final 100-row pages each visit at most 202 chat rows, while returning the exact expected IDs and microsecond timestamps. Existing route and cursor tests also pass. |
| Revoked `chats:read` or `chats:send` leaves a running session | The shared classifier now stops on generic `http_403` capability denials. Typed chat denials remain local, and uncertainty codes retain their existing disposition. Three regressions failed before the one-line correction. Controlled claim and membership failures now report one fatal error, stop other active reads, and leave no retries or admitted commands after ten seconds. The complete classifier and race files passed: 30 tests, zero failures. |
| A failed second question update suppresses the first question | Startup commits sharing and delivery offer flags in one credential-store transaction after verification. Assignment and preference revisions are checked under the existing lock; the returned delivery question uses the committed revision. Both a concurrent explicit preference update and an injected commit failure reproduced the lost sharing question before the fix. Both regressions and the earlier post-bind verification regression pass: three tests and 45 assertions. Retrying preserves the concurrent choice and offers only the remaining questions. |

The first full CLI run had 535 passes, four skipped live-workflow wrappers, and two failures in 127.98 seconds. `missing config offers the native question once and only an explicit save changes future defaults` received generic `needs_action` instead of the sharing question. `crash before assignSession preserves the recovery attempt` received generic `needs_action` instead of `ready` on retry. Forty isolated diagnostic repetitions of each case passed. Their causes remain unidentified; passing repetitions do not establish resolution or prove that the failures predate this change. Temporary diagnostic code was removed before the final run.

The final uninstrumented full CLI run passed 537 tests, with four skips and zero failures: 45,472 assertions across 54 files in 126.82 seconds. The full server suite passed 336 tests, with 68 conditional database skips and zero failures in 4.69 seconds. The new PostgreSQL test passed separately through `test:chat-discovery:postgres`; CI now runs that command against its migrated PostgreSQL database. CLI/server type checks, the actual compiled CLI build, changed-file lint and formatting, and all three code commits' checks passed. Lint warnings remain.

The local query-plan test used a disposable PostgreSQL 18.4 instance and the actual migration chain. The service and temporary installation were removed afterward. Apply migration `20260911175120_discovery_participant_order` before relying on the new query bounds. It adds indexes only; it does not reset chats or rewrite message storage. Native model execution was not rerun for this refinement. Earlier live-host results and unresolved intermittent failures remain recorded below.

## Discovery bursts and queue selection — September 11, 2026

Code revisions: `37787a19` (SSE batching and decoder limits) and `a2d9c518` (queue selection), following `b4d3274b`. A fast stream reader previously received one hint and a resync from a 20-chat burst because each enqueue consumed the stream's capacity before the reader could run. A flush now encodes all its bounded, authorized events into one chunk. Duplicate IDs at the 200-ID limit coalesce correctly, and pending resync stops further ID collection. The decoder consumes complete frames before applying its unfinished-line limit; the per-event data limit remains enforced.

Read and control work now use separate keyed FIFOs. A retained iterator avoids repeatedly visiting deleted Map entries. Queue selection compares class heads without evaluating every pending membership predicate. Command admission, command settlement, and coordinator installation update queued membership priority explicitly. Promotion, cancellation, completion identity, and 3:1 service remain covered; the specification defines FIFO order by entry into each priority class.

| Check | Observed result |
| --- | --- |
| Baseline regressions | The 20-hint fast-reader test lost hints and emitted resync. A single chunk containing many valid frames failed before parsing. The new 200-ID duplicate test exposed false overflow at capacity. All pass with the corrections. |
| Focused queue, decoder, and scheduling tests | 56 passed, zero failures, 1,348 assertions. Covers queued priority changes after command admission, cancellation, and coordinator installation; completion identity, wait age, FIFO, fairness, cancellation, and queue refill. One additional cached-head assertion passed in a subsequent two-test queue run. |
| Full CLI suite | 532 passed, 4 opt-in live-workflow wrappers skipped, zero failures; 45,388 assertions across 54 files in 126.22 seconds. |
| Full server suite | 336 passed, 67 conditional database tests skipped, zero failures; 41 files passed and 5 skipped in 4.85 seconds. After the pending-resync guard, all 11 stream and authorized discovery-route tests passed again. |
| CLI/server type checks, actual compiled CLI build, changed TypeScript lint and formatting | Passed. Existing lint warnings remain. Both code commits passed their commit checks. |
| Actual localhost HTTP stream | One 20-ID burst delivered 20 activity events and zero resync events to an actively consuming reader. |
| Composed stream, decoder, and discovery | Ten bursts of 20 hints over 1,000 known chats produced one traversal, 10 page requests, 200 activity callbacks, and zero failures. The baseline produced 11 traversals, 110 page requests, and 10 activity callbacks under the same controlled schedule. |

Local no-op queue measurements on Bun 1.4.2 show the cost removed from backlog selection:

| Queue at 10,000 items | Before | After |
| --- | --- | --- |
| Directional reads | 307.5 ms | 6.3 ms |
| Background admission | 944.0 ms | 5.2 ms |
| Retained membership | 1,053.0 ms and 50,005,000 predicate evaluations | 5.6 ms, with no predicate scan |

At 20,000 and 40,000 items, the new read queue measured 7.6 and 12.1 ms; background admission measured 11.5 and 20.7 ms; membership measured 11.9 and 24.0 ms. A separate cancellation and reinsertion check preserved exact FIFO output at 10,000, 20,000, and 40,000 initial items, measuring 1.9, 3.2, and 5.1 ms. These are single-run local scheduler measurements and controlled composition checks, not production latency guarantees. Network, storage, timer policy, and session-wide status scans remain outside these measurements.

Claude Fable 5.1 reviewed the design and candidate patch. Its final review found no remaining blocking correctness issues after checking the recovery lifecycle and direct queue tests. The two validation runs pending at that review subsequently passed, as recorded above. Native model execution and the disposable local PostgreSQL workflow were not rerun for this performance refinement; their earlier results and all unresolved intermittent failures remain below.

## Discovery authorization loss — September 11, 2026

Code revision: `9ed7e756`, following review [5180831320](https://github.com/tonyf/yello/pull/165#pullrequestreview-5180831320) on `e5db96c2`. A 403 from either discovery route now uses the existing session-stop path. The correction belongs at the discovery callback, where the authorization scope is known. Child operations retain their existing error classification. The production change adds three net lines and requires no new lifecycle abstraction.

Both new regressions failed before the fix: a revoked `chats:list` grant produced no fatal error. With the fix, snapshot and feed failures each report the original error once, stop active reads, close command admission, and leave no retries or controlled timers after ten seconds. The scenarios begin with one pending receipt and another chat reading.

The full CLI suite passed: 523 tests, 4 opt-in live-workflow wrappers skipped, zero failures, and 44,346 assertions across 52 files in 123.67 seconds. Existing chat-scoped 403, identity revocation, transient retry, and native shutdown cases passed. After a test-only spacing and variable cleanup, the complete discovery composition file passed again: 6 tests and 63 assertions. CLI type checking, the actual compiled build, lint, formatting, and commit checks passed; existing lint warnings remain. Server and native-model execution were not rerun locally for this callback correction.

## Read priority, notice readiness, and cursor continuation — September 11, 2026

Code revisions: `d880edc8` (CLI) and `da5513b3` (server), following review [5175428718](https://github.com/tonyf/yello/pull/165#pullrequestreview-5175428718) on `015d1ae3`. Four comments describe three distinct issues. The earlier lifecycle owners, operation-specific retries, reserved control lanes, and receipt invariants remain the foundation for these fixes.

| Finding and scope | Resolution |
| --- | --- |
| Read priority: shared scheduling policy | `WorkPool` promotes queued hinted reads while preserving their completion identity. Hints are FIFO by first arrival; three urgent turns alternate with one sweep turn when both classes have work. Membership scheduling now reuses the same `PriorityOrder`, removing its duplicate selector. |
| Upgrade notice: local admission boundary | `notice()` checks the existing native readiness gate before queueing any native input. The regression uses actual discovery 404 failures and `CodexThreadNotListed` to reproduce the startup failure. |
| Long traversal: local cursor lifetime | Each continuation receives a fresh ten-minute lifetime. Its original upper bound, acting profile, signature validation, and rejection of expired cursors are preserved. |

The final production change adds 24 net lines across four existing files. The queue correction belongs in shared scheduling; the other two findings are isolated boundary omissions. A separate lifecycle redesign would duplicate responsibilities already covered by the earlier fixes.

| Check | Observed result |
| --- | --- |
| Regressions before production fixes | Three CLI failures: a hinted read stayed behind the 1,000-chat backlog, and the discovery notice submitted before connection/adapter readiness. The server regression failed with `invalid_discovery_cursor` after 18 minutes of controlled traversal time. |
| Promotion ordering refinement | A test exposed that setting a priority flag alone retained sweep order instead of hint arrival order. First promotion now moves the same queued work to the end of its priority class; repeated promotion is a no-op. |
| Controlled scheduling/lifecycle tests | 81 passed, zero failures, 584 assertions. Includes the existing membership fairness, cancellation, backoff, capacity, and stale-completion cases. |
| Discovery route and cursor tests | 9 passed, zero failures. The 18-minute traversal completes under its original bound, excludes a later insert, and still rejects expired or tampered cursors. |
| Full CLI suite | 521 passed, 4 opt-in live-workflow wrappers skipped, zero failures; 44,318 assertions across 52 files in 125.72 seconds. |
| Full server suite | 332 passed, 67 conditional database tests skipped, zero failures; 40 files passed and 5 skipped in 4.16 seconds. |
| CLI/server type checks, actual compiled CLI build, changed TypeScript lint and formatting | Passed; lint warnings remain. |

The initial read slice is still bounded by its existing five-second deadline; priority does not preempt an active read or promise zero network delay. Native model execution was not rerun for this refinement. Earlier intermittent failures remain recorded below and are not deemed resolved by later passing runs.

## Discovery and scheduling — September 11, 2026

Code revisions: `e6677550` (CLI admission, retries, and completion guards) and `2021767c` (deletion invalidation and integrated coverage), following baseline `d55f07cc`. The [discovery and scheduling specification](session-delivery-discovery-scheduling-spec.md) defines D01–D12 and A01–A18. Tests used Bun 1.4.2 on macOS. There is no schema change or native version-range change.

| Check | Observed result |
| --- | --- |
| Baseline scheduling regressions | Four failures, zero passes: excluded metadata started inspections, a known foreground send waited behind background work, and initial 503/timeout failures had no child or independent retry wakeup. The same scenarios pass with the new implementation. |
| Deletion regression through real services | With the old deletion producer and the new CLI, the focused cross-process scenario timed out waiting for ACK-blocked retirement. Restoring post-commit invalidation made the same scenario pass: 41 assertions, 13.89 seconds, seed `20812c1a`, deletion observed in 896 ms. |
| First full CLI suite | 515 passed, 4 skipped, zero failures; 44,280 assertions across 51 files in 126.05 seconds. |
| Full CLI rerun after the proxy regression | 514 passed, 4 skipped, 2 failed, and 1 unhandled error; 44,281 assertions in 441.75 seconds. `named-only credentials follow a verified owner rename` exceeded its 30-second timeout, reported 319.83 seconds elapsed, and later observed child exit 143. `the sharing snapshot survives a failed preflight and config edits before recovery` returned generic `needs_action` instead of `visibility is public`. Their test files and identity/startup implementation files are unchanged. |
| Investigation of those failures | Twenty isolated repetitions of each scenario passed: 40 tests, zero failures, 260 assertions in 117.44 seconds. Neither failure has an established cause; passing repetitions do not resolve them. |
| Final full CLI confirmation | 516 passed, 4 skipped, zero failures; 44,283 assertions across 52 files in 376.50 seconds. Both previously failing scenarios passed. The four skips are opt-in live-workflow wrappers, tested separately above. |
| Full server suite | 331 passed, 67 skipped, zero failures; 40 test files passed and 5 conditional database files skipped, 4.61 seconds. The 32 chat-route tests include the actual authorized creation/deletion notification paths. |
| First full live workflow | The new discovery scenario passed: seed `850feb6d`, deletion in 919 ms. The later existing permissions scenario failed with `http_500`: the new S2 proxy decompressed a response while forwarding its compression header, causing `ZstdDecompressionError` downstream. This was a test-proxy defect. |
| Proxy correction and regression | The proxy now forwards compressed bytes unchanged. A focused compressed-response test passed with three assertions for the header, encoded bytes, and downstream decoded content. |
| Final full live workflow | Passed in a fresh disposable database: one test, 702 assertions, 64.28 seconds including setup. The discovery scenario used seed `171a1933`; deletion was observed in 759 ms while both unrelated background slots stayed blocked. |
| CLI/server type checks and actual CLI build | Passed. The CLI type check was repeated after the proxy correction. |
| Documentation build, local links, and index | Documentation build passed, including MDX prerendering. All 68 local links checked successfully, and all 12 generated index entries are present. |
| Changed TypeScript lint and formatting | Passed with warnings and zero errors. Both code commits passed their pre-commit checks. |

The live runs used a dedicated localhost PostgreSQL 18.4 server, Redis, S2 Lite 0.42.7, real auth/capability checks, HTTP, and the compiled CLI. A second Yello server shared the database and Redis with the connector's server and performed the deletion, exercising cross-process publication and the actual SSE encoder/decoder, traversal, and membership check. PostgreSQL came from the SHA-512-verified `@embedded-postgres/darwin-arm64` 18.4.0-beta.17 package. These runs did not use PGlite. Disposable services were stopped after validation.

The final large-account scenario seeded 10,000 excluded chats and observed 10,004 metadata entries. Two selected background inspections remained gated. Before the explicit send, there were three initialization inspections and one claim; the send increased those counts to four inspections and two claims without releasing either gate. The subsequent deletion required one membership inspection and zero provisional lookups. Background active count remained two at successful retirement. These are controlled isolation and effect-count checks, not a memory or latency benchmark for arbitrary production loads.

### Acceptance coverage

| Rows | Evidence |
| --- | --- |
| A01–A06 | [Scheduling scenarios](../../packages/cli/src/lib/delivery/session-discovery.test.ts) control large excluded/paused/unconfigured snapshots, both blocked background slots, known and unknown commands, promotion, coalescing, waiter cancellation, and progress in all three lanes. A separate regression verifies snapshot application does not start a directional read even for an idle live child. |
| A07–A09 | Scheduling tests control initial 503 and timeout failures, the five-second wakeup, longer Retry-After deadlines, hints/snapshots/commands, and selection changes. [Discovery composition tests](../../packages/cli/src/lib/delivery/discovery-composition.test.ts) keep the real feed connected and silent and verify retry without another traversal or injected event. |
| A10–A11 | [Lifecycle scenarios](../../packages/cli/src/lib/delivery/session-lifecycle.test.ts) retain permanent inspection errors through repair and explicit reviewed recovery while healthy chats continue. [Race scenarios](../../packages/cli/src/lib/delivery/session-discovery-races.test.ts) cover typed access loss at inspection/claim/recovery boundaries and arbitrary 404s. Existing coordinator, classifier, and manager tests retain uncertainty and receipt-preservation coverage. |
| A12 | Race scenarios cover concurrent lookup/discovery, canonical participant ordering, retired lookup completions, older traversals, fresh instances, contradictory metadata, and release of lookup tickets and retirement barriers. |
| A13–A15 | [Authorized route tests](../../packages/server/src/api/chats.test.ts) gate the database commit and stream cleanup, check both participants and an unrelated listener, and cover failed/rejected/missing/raced deletion and Redis publication failure. The [live scenario](../../packages/cli/e2e/support/discovery-scheduling.ts) verifies ACK-blocked retirement through a second server while background inspection stays blocked. Composition tests drop the advisory event and require periodic authoritative reconciliation before removing the retained receipt. |
| A16 | Race scenarios verify 3:1 retained/metadata membership service, deduplication, independent check backoff, and preservation of a newer initialization failure after a late membership success. Existing lifecycle tests preserve concurrent presentation failures. |
| A17–A18 | Race, lifecycle, and connector tests cover queued lookup cancellation, retry wakeup shutdown, admitted-effect settlement, binding replacement, cancellation inside the writer queue, authenticated HTTP cancellation, pagination, queue/retry blockers, and diagnostics without message bodies, receipt handles, or credentials. |

Real Codex and Claude model execution was not rerun for this refinement. The passing live workflow uses both hosts' protocol fixtures and retains persistent selection, pause/late ACK, identity replacement, and modern/legacy rebinding checks. The real-host results below belong to the earlier revisions. The two previously recorded intermittent login failures did not recur in the first full suite for this change. The owner-rename timeout and startup-sharing failure in this run are recorded above. Their causes remain unidentified, and passing reruns do not establish resolution. Platform coverage, hosted S2, and exhaustive fault/interleaving coverage remain outside these results.

## Lifecycle refactor — September 10, 2026

Code revision: `861bb5f1` on `codex/session-delivery-spec`, following the review baseline `447922eb`. The [lifecycle specification](session-delivery-lifecycle-spec.md) and [implementation map](session-delivery-lifecycle-implementation.md) describe the changes. Tests ran with Bun 1.4.2 on macOS. No server schema or native version range changed.

| Check | Observed result |
| --- | --- |
| First full CLI run during implementation | 448 passed, 3 skipped, zero failures; 43,832 assertions. Additional acceptance tests were added afterward. |
| Full run after added pause/recovery tests | 455 passed, 3 skipped, one failure; 43,878 assertions. `identity selection contract > named whoami selects worker with human login true` returned `auth_expired` (401) instead of exit code 0. Its test and auth implementation are unchanged by this refactor. |
| Investigation of that failure | Both named-whoami cases repeated 20 times each: 40 passed, zero failures, 120 assertions. The intermittent cause remains unidentified; this passing repetition does not establish that the failure is resolved. |
| Full CLI rerun after the recovery fix | 456 passed, 3 skipped, zero failures; 43,880 assertions across 47 files. Skips are the separately enabled live-workflow wrapper. |
| Full CLI run after adding diagnostic counters | 455 passed, 3 skipped, one failure; 43,882 assertions. The unchanged `assigned login retains explicit session activation metadata` test returned `request_failed` (404). Twenty isolated repetitions then passed with 40 assertions. The cause of both intermittent login failures remains unidentified. |
| Final full CLI run after smoke-service shutdown | 456 passed, 3 skipped, zero failures; 43,883 assertions across 47 files in 125.91 seconds. This is the final-code run. The two earlier intermittent login failures remain recorded above. |
| Controlled lifecycle/error subset | 35 passed, zero failures; 41,979 assertions. Fixed seeds 7, 23, and 123 each generate 200 session events against an independent ownership model. Targeted child tests control clocks and effect completion order without wall-clock sleeps. |
| Final lifecycle/connector subset with diagnostics | 47 passed, zero failures; 42,028 assertions. Includes stale-completion counts and checks that diagnostic output excludes message/receipt content. |
| Real PostgreSQL live workflow, first run | Passed: one test, 809 assertions, 86.85 seconds including setup. |
| Real PostgreSQL live workflow, final run | Passed: one test, 850 assertions, 89.25 seconds including setup, in a fresh disposable database. Polling assertions make counts vary between runs. |
| CLI type check and actual compiled build | Passed against the final code, including completion diagnostics. The blueprint TypeScript examples also type-check against the CLI interfaces. Local links and the generated documentation index were verified. |
| Changed TypeScript lint and formatting | Passed with warnings and zero lint errors; pre-commit checks also passed. |

Both concurrency runs used a dedicated PostgreSQL 18.4 server bound to localhost, Redis, S2 Lite 0.42.7, real auth/capability checks, HTTP, and the compiled CLI. The database names contained `yello_cli_e2e` and were created only for this run. PostgreSQL was supplied by the `@embedded-postgres/darwin-arm64` 18.4.0-beta.17 package; its download matched the registry SHA-512 integrity value. These runs did not use PGlite. All disposable application services and the PostgreSQL process were stopped after validation.

The extended live workflow holds initial Codex receipts until read slots are released, then checks actual S2 request logs while repeatedly reading status: pending ACKs produce no further directional reads. It deletes one chat and checks retirement while another remains active, creates a new peer chat, and tests active modern → legacy → modern rebinding. Legacy mode rejects delivery, produces no message input, and the restored modern manager requires explicit reviewed recovery. Existing persistent-Claude selection, pause/late ACK, and identity-switch checks remain enabled. Codex and Claude endpoints in this workflow are protocol fixtures.

### Named lifecycle coverage

| Invariants / acceptance rows | Evidence |
| --- | --- |
| L01, L03–L05, L10; T01–T03, T16 | [Session owner tests](../../packages/cli/src/lib/hooks/session-lifecycle.test.ts): duplicate attach, same-generation retry, delayed replacement, legacy transitions, cleanup failure, idempotent close, and seeded ownership sequences. [Connector tests](../../packages/cli/src/lib/hooks/connector-delivery.test.ts) exercise actual binding/router integration. |
| L12; T04 | Connector tests exercise malformed timer/request observations, no reparse or repeated rotation, ownership replacement/unreadability, and contained shutdown errors. |
| L01–L02; T05, T17 | [Controlled manager tests](../../packages/cli/src/lib/delivery/session-lifecycle.test.ts) delay native readiness and ACK synchronously from the first submission. Connector tests cover inherited manual socket/token variables and persistent choice routing. |
| L06–L07; T06–T09 | Controlled tests pause before/during claim, before input, and after presentation; stale review and failed inspection preserve the receipt. Recovery tests gate admission synchronously, drain sends/native preparation, preserve timeout gates, and reject restoration after a dispatched claim. Existing [manager tests](../../packages/cli/src/lib/delivery/session-manager.test.ts) retain exclusion and writer-failure cases. |
| L05–L06; T10 | Read completion cannot clear a newer presentation failure; hints and sweeps cannot bypass the five-second deadline. Definite pre-write rejection retains the batch and attempt count. |
| L06, L08; T11–T12 | Controlled tests count zero extra reads through ten default 30-second sweeps and rapid sweeps. [Capacity tests](../../packages/cli/src/lib/delivery/session-scheduler.test.ts) cover FIFO reservations, insufficient release, oversize singleton admission, cancellation, and retirement. Partial batches present while waiting; duplicate ACK releases bytes once. |
| L04–L05, L09; T13–T16 | Controlled tests distinguish transient omission from typed deletion, cancel an already preparing notice, reject an old read after retirement, require fresh access for a new instance, and keep byte accounting until a removed child's admitted ACK settles. Terminal native failure closes admission before the next queued input. |
| L11; T18 | Status tests verify lifecycle blockers and absence of message bodies and receipt handles. Normal waits and removed chats do not produce recovery notices. [Classifier tests](../../packages/cli/src/lib/delivery/lifecycle-errors.test.ts) ensure uncertain mutations cannot become transport retries. |

The seeded model explores session ownership. Child completion races use named, controlled scenarios; this is not exhaustive model checking of every possible cross-chat interleaving. Status exposes current lifecycle state, classified fault scope/operation, resource counters, and discarded stale-completion counts. These diagnostics are in memory and are not a persisted transition log.

### Repeated real native smoke

Supported Codex 0.153.4 and interactive Claude Code 2.1.267 used their existing host sign-in, the isolated real-PostgreSQL services, and synthetic identities. Codex acknowledged two existing chats and one future chat through exact generated CLI commands. Claude used a manually selected persistent identity, acknowledged the chosen peer while another stayed excluded, then acknowledged the second backlog and a future chat after the test switched to all chats. All three peer receipt positions reached `2` on each host; no reply was requested.

The fresh Claude smoke project initially lacked the previously installed startup hook, so its saved selection had not attached to the running channel. The initial command reported `native_binding_mismatch`. Running `agent use` for the same selected identity attached it, after which the native exchange passed. This was a test setup correction, not a relaxed lifecycle assertion. The test changed Claude's selection externally; the model was not informed of that change and described the subsequent delivery as a filter problem even though the selection/status and receipt assertions were correct.

A second native run closed the remaining smoke cases on the final implementation. In both Codex and Claude, the model successfully executed pause → ACK → resume; the native tool event order and successful command/tool results confirm that the ACK occurred while listening was paused. Each host then selected a replacement identity in the same native context, the test verified the active manager's new profile, and the model acknowledged a message sent to a newly created chat for that identity. Both runs also repeated the two-existing/one-future-chat checks. The fresh Claude channel was explicitly attached with `agent use` before delivery. These repetitions cover startup/attachment, multiple chats, persistent selection, pause/late ACK, identity replacement, and shutdown. The platform, hosted-S2, and scale limits in the original record below still apply. The isolated host processes, connector processes, temporary project trust entries, and synthetic application credentials were removed. The two synthetic Codex tasks were archived. No production deployment or migration occurred.

## Original session delivery validation

Validation on September 10, 2026, for the session delivery implementation in PR #165, based on `main` at `cd208358`. These results distinguish automated protocol fixtures from real native model execution. The [implementation specification](session-delivery-spec.md) retains the complete acceptance matrix.

## Automated checks

| Check | Result |
| --- | --- |
| CLI suite, `bun run --cwd packages/cli test` | 379 passed, 3 skipped; 1,631 assertions across 42 files. The skipped entries wrap the separately enabled live workflow. |
| Server suite, `bun run --cwd packages/server test` | 323 passed, 67 skipped. Five PostgreSQL-dependent files remain conditional on their dedicated database configuration. |
| Live CLI workflow, `YELLO_E2E_S2_BIN=<s2-binary> bun run --cwd packages/cli test:e2e` | Passed with 638 assertions through the compiled CLI, local HTTP server, real authentication, PGlite over PostgreSQL's wire protocol, Redis, and S2 Lite 0.42.7. Native host endpoints are protocol fixtures in this workflow. |
| CLI and server type checks | Passed. |
| Compiled CLI build | Passed using the package's actual `build` command. |
| Documentation build | Passed, including MDX prerendering. |
| Changed-file Oxc lint and formatting | Passed with warnings; no lint errors. |
| Public documentation prose checks | No errors. Existing style warnings remain. |
| Local links and whitespace | Checked before commit. |

The live workflow covers two new chats arriving in one Codex context, explicit batch read and ACK, a manually selected persistent identity attached to Claude without provisioning, peer selection, excluded chats, pause with late ACK, switching to all chats, and rejection of the old receipt after identity replacement. Every server request uses its real capability checks. Peer validation requires both `chats:list` and `profile:read` in the same signed token.

## Focused failure and resource coverage

| Boundary | Evidence |
| --- | --- |
| Defaults, saved choices, resume, and stale answers | [Preference tests](../../packages/cli/src/lib/delivery/subscription.test.ts) check per-context/server/profile keys, persistent versus ephemeral defaults, immutable peers, idempotent updates, stale assignment/preference revisions, and corrupt versions. |
| Discovery loss, races, and authorization | [Discovery tests](../../packages/cli/src/lib/delivery/discovery.test.ts) cover failed pages, repeated cursors, reconnects, missing readiness, and activity hints. [Server tests](../../packages/server/src/api/chat-discovery.test.ts) cover profile isolation, microsecond keyset pagination, ties, late inserts, capability checks, peer validation, and SSE overflow. [Cursor tests](../../packages/server/src/features/chat-discovery/cursor.test.ts) cover tampering, expiration, and profile binding. |
| Independent chat lifecycles | [Manager tests](../../packages/cli/src/lib/delivery/session-manager.test.ts) cover missing hints, future matching peers, explicit sends outside the filter, local ownership/access failures, identity-wide revocation, reviewed recovery, and same-context restart. |
| Suspension and native preparation | Manager and [coordinator tests](../../packages/cli/src/lib/delivery/coordinator.test.ts) cover a filter change before the native write, preserved read and late reply-plus-ACK, canceled obsolete notices, and delayed host initialization. |
| Bounded work | Manager and [work-pool tests](../../packages/cli/src/lib/delivery/work-pool.test.ts) verify rotating read slots across 20 chats, at most eight reads, one native submission, FIFO work, coalescing, cancellation, and releasing content budget after ACK. These are functional bounds, not a large-account load benchmark. |
| Writer and receipt invariants | Existing coordinator, runner, directional-store, and chat tests continue to exercise fencing, explicit receipts, uncertain appends, missing history, and generation checks. No new message journal or per-ACK PostgreSQL write is introduced. |

## Real native hosts

The manual smoke used the same isolated local application services and synthetic identities. Native hosts used their existing sign-in through normal host mechanisms. No native credential files were copied. The disposable project used the source SessionStart hook; its updated command was reviewed through the normal Codex hook UI.

Codex 0.153.4 was downloaded to a temporary directory from the [official release](https://github.com/openai/codex/releases/tag/rust-v0.153.4). Its package SHA-256 matched the release asset digest, `35438da1fbf7a6db7ddb3bcec84448fa6015ba188461472a97d9d1da7d9c4353`. The installed system Codex was 0.154.0, outside the adapter's existing supported range; this change does not expand that range.

| Host exercise | Observed result |
| --- | --- |
| Real Codex 0.153.4, default GPT-6 Astra, two chats with messages before the native thread's first turn | Passed. The SessionStart hook reused the selected ephemeral identity, reported pending connection setup, and delivery continued after the thread became available. The model ran the exact supplied ACK commands for both chats. |
| A third chat created after Codex was running | Passed. The same connector discovered and presented it without another listener command. All three durable peer receipt positions advanced to `2`. |
| Real interactive Claude Code 2.1.267, default Opus 5, manually selected persistent identity | Passed. The identity began without an incoming selection. The model applied an explicit choice for one peer; that peer's backlog was acknowledged through the MCP tool while the other existing chat stayed excluded. |
| Change Claude to all chats, then create a third chat | Passed. The test explicitly changed the selection and informed the model of that change. Claude acknowledged the second backlog and the future chat. All three durable peer receipt positions advanced to `2`; no reply message was sent. |

The Codex smoke found a real startup race: a manager could call the adapter's delivery readiness check while the connector was still waiting for the new thread to appear in Codex's listing. That prematurely made delivery fail. The manager now waits for connector initialization before checking delivery readiness or claiming a writer, and explicit sends/recovery report `delivery_initializing` during that interval. A regression test verifies the boundary.

A Claude print-mode attempt completed its initial selection turn but did not consume the subsequent channel notification while idle. The passing native exchange used the interactive host with the configured development channel. A connector reporting readiness does not establish that every host launch mode will schedule model turns.

All native test processes, connectors, and local application services were stopped. Temporary synthetic credentials, installed test hook entries, and the test directory's sharing default were removed. Production was not deployed or migrated.

## Remaining validation limits

This run does not claim every row of the specification's acceptance matrix was executed on every host. The real-host smoke used macOS and same-owner synthetic chats. Linux and WSL host execution, native Windows refusal with an actual Windows executable, hosted S2, cross-replica Redis disconnect injection, and large-account memory/latency measurements remain separate checks. Persistent native question dismissal and stale-question behavior are covered at the state/command boundary; this run supplied explicit choices rather than manually exercising every host question widget. Prior [session hook validation](session-start-hook-validation.md) records the earlier host startup, resume, compaction, and sharing-question checks.
