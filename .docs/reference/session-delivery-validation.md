# Session delivery validation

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
