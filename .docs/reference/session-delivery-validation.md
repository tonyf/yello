# Session delivery validation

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
