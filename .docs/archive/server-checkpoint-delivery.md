# Server-owned checkpoints for native session delivery

Archived alternative; not implemented. The current architecture is the [two-stream native delivery protocol](../reference/native-delivery-protocol.md), with messages and receipts in S2 and no local delivery journal.

Exploration, 2026-09-09. This proposes an alternative to PR #151's local SQLite inbox; it does not change production delivery. The recommendation is to retain messages in S2, keep consumer progress and a bounded presentation reservation in PostgreSQL, and make local receiver processes disposable.

## What changes

#151 advances its source checkpoint when it transactionally copies a batch into the local inbox. The inbox then owns recovery until the agent acknowledges. This design advances the consumer checkpoint only when the agent acknowledges; S2 owns recovery in between.

There are three distinct positions: the durable consumer checkpoint, the current connection's read position, and the source tail. Only the first authorizes skipping incoming messages on reconnect. Reading a frame, writing a native notification, and receiving a successful `turn/start` response do not advance it.

S2 reads support starting at a sequence number and following future records. Yello would store its own consumer checkpoint; the read API is not a consumer acknowledgment API. S2's append acknowledgments concern durable writes, not agent receipt. See [S2 reads](https://s2.dev/docs/api/records/read) and [S2 protocol](https://s2.dev/docs/api/protocol).

## Why an offset alone is not quite enough

An offset suffices for replay if arbitrary duplicate presentations are acceptable. Two consumers can both read the same offset and both wake the session. They can repeat this after every reconnect while acknowledgment is delayed. An in-memory mutex handles one process, but not a separate hook process, another API instance, or another machine.

A single persistent reservation for the outstanding message prevents routine competing presentations and retains the retry budget across restarts. It contains a source range and attempt metadata, not a message copy or an unbounded delivery history. It does not make native input exactly once.

| State | Proposed owner | Reason |
| --- | --- | --- |
| Message history | S2 | Replayable canonical source |
| Consumer checkpoint and source generation | PostgreSQL, per identity/chat | Progress survives device loss and route changes |
| Host/session destination, route epoch, pause state | PostgreSQL | Shared ownership across machines |
| Outstanding source range, attempt token, cooldown and retry count | PostgreSQL, at most one per identity/chat | Hooks and push contend for the same reservation |
| Credentials and native session discovery/configuration | Local files and harness | Required to authenticate and reach the session |
| SSE buffer, connection status, local scheduling | Memory | Safe to discard and replay |

The consumer key must describe the intended semantics. For one destination per identity/chat, use `(identity_id, chat_id)` in the server's namespace. Do not include a replaceable worker/runtime ID in the progress key. Deliberate fan-out to multiple independent consumers requires an additional consumer ID; otherwise one session's acknowledgment suppresses delivery to all the others.

## How delivery would proceed

The destination subscribes to a Yello SSE endpoint authenticated for its registered host/session. PostgreSQL remains authoritative for its assigned chats and checkpoints. Each chat's S2 reader starts at its checkpoint. SSE may advertise a pending incoming message, but advertising does not reserve native presentation or commit consumer progress.

Before native I/O, a hook or worker requests a presentation reservation. The server validates the source range and atomically checks authorization, destination, route epoch, checkpoint, pause state, cooldown, and retry budget. It persists the reservation before returning a receipt token. A competing caller receives no presentation permission. A lost reservation response leaves a conservative reservation that can be retried after its cooldown.

The token binds identity, chat, source generation, destination, route epoch, start/end positions, and attempt ID. It can be authenticated by a server signature; the agent cannot choose an arbitrary future offset. The model uses an issued-token oracle instead of cryptography. Preview/SSE tokens must not authorize acknowledgment. Range validation against S2 happens outside a database transaction, followed by a conditional commit against the exact captured checkpoint and route epoch. No PostgreSQL lock stays open across S2 or native network I/O.

The agent acknowledges that token with a separate authenticated request. One transaction compares the route and source generation, advances `next_position` from the exact authorized start to the end, and clears the outstanding reservation. Repeated authentic acknowledgments whose end is already behind the checkpoint are no-ops. Never implement this as `max(current, client_offset)`.

An acknowledgment from an earlier presentation attempt for the same message and unchanged route remains valid, even after its cooldown elapsed and a repeat was reserved. Requiring the newest attempt ID would reject legitimate slow agents. Route changes, credential revocation, and source-generation changes still invalidate the old token. A retry after a handoff may report stale ownership rather than success; it must never mutate progress.

For the first version, allow one outstanding incoming message per chat. This makes a contiguous checkpoint sufficient; no out-of-order acknowledgment bitmap is needed. Different chats progress independently. A session may serialize its native writes locally; a slow chat must not block collection for every other chat.

Acknowledgment changes wake a live reader, with a database recheck or bounded reconciliation covering missed notifications and API restarts. SSE connection replacement does not create a new route epoch or reset the retry budget. The existing stream closes connections periodically to refresh authorization, so reconnection must be routine. The server should stop advancing a chat reader once its outstanding incoming message is reached, or use a strictly bounded disposable buffer.

## Failure cases and their outcomes

| Case | Required behavior |
| --- | --- |
| Crash before reservation commits | No native write permitted; reconnect reads the same checkpoint |
| Reservation commits but response is lost | No offset advance; cooldown expires and the same range becomes eligible |
| Crash after reservation, before native write | Same replay behavior; one attempt may be conservatively consumed |
| Native write succeeds, response is lost | Treat as uncertain; replay is possible, never silently acknowledge |
| Agent receives input but never acknowledges | Repeat after cooldown up to a persistent budget, then require attention |
| ACK commits but its response is lost | Repeating ACK is a no-op; SSE resumes after that message |
| ACK is delayed beyond a repeat attempt | Accept it if the message and route are still current |
| ACK for a later, unoffered record | Reject; no skipping an earlier incoming message |
| Duplicate SSE connection or hook/push race | Both may see a hint; only one wins the presentation reservation |
| API process restarts | Read checkpoint/reservation from PostgreSQL and reconstruct content from S2 |
| Local machine restarts or local config is lost | Re-register/authenticate the destination, recover server progress; no local inbox recovery |
| Machine is offline | Keep its route assigned; availability alone must not reassign delivery to another machine |
| PostgreSQL is unavailable | No new reservation or ACK commit; reconnect/retry later. Already-written input may still execute |
| S2 is unavailable | Preserve progress and retry. An authenticated receipt already issued can still ACK its known range if route/auth remain valid |
| Session is paused | Stop new reservations; accept ACKs for already-issued input under the unchanged route |
| Identity removed, credentials revoked, or Claude session replaced by `/clear` | Revoke/rotate the destination binding; old tokens cannot authorize new progress |
| Codex unloaded, archived, approval-blocked, or unsupported subagent | Do not infer receipt. Wait, report unsupported state, or use an eligible hook; resuming remains a separate adapter feature |
| Malformed or unknown source record | Stop that chat explicitly; do not classify it as irrelevant and skip it |
| Source trimmed or recreated | Report a gap/generation change. Never reset to tail automatically |
| Many chats or a hot chat | Independent checkpoints, bounded prefetch, fair scheduling, explicit capacity limit |

## Handoffs cannot retract native input

A normal handoff waits for the outstanding message to be acknowledged or for a positively confirmed no-write rejection. It changes destination and increments the route epoch atomically, leaving the checkpoint where it is. No inbox or receipt history moves between receivers.

A forced handoff revokes the old epoch and replays from the same checkpoint at the new destination. Preserve the current message's retry budget/cooldown rather than granting unlimited new attempts on each handoff. The old session's ACK is rejected. But a native request started before revocation may still finish afterward. Checking ownership immediately before native I/O narrows this window; it cannot eliminate it. Lease expiry has the same limitation. Guaranteeing no late presentation would require harness-side idempotency/fencing or stopping the old harness before transfer, potentially sacrificing availability.

Claims and releases should be explicit. A dead transport lease must not silently move a chat to the identity default. Existing default/explicit-route policy can remain, but route changes must resolve to versioned per-chat ownership; changing a default over many chats needs per-chat conditional transitions rather than moving data.

## What acknowledgment means for work and replies

Choose a delivery guarantee, not an implicit task-completion guarantee. Here ACK means the agent has received and accepted or deliberately ignored the input. ACK does not prove an external action succeeded. If the agent acknowledges and then crashes before doing work, the delivery service will not replay it. If it acts first and crashes before ACK, it may act again after replay. Moving the checkpoint cannot atomically coordinate an arbitrary agent side effect.

For Yello replies, derive an operation key from the stable incoming source identity/position and an explicit reply slot, independent of attempt, destination, and regenerated content. Retrying the same slot with the same content returns the existing result; different content conflicts and requires reconciliation. PR #151 currently includes reply content in its key, so a replay that generates different wording can send a second reply. The existing server sender already supports client-message-ID idempotency and content conflicts; it provides a place to implement the stronger convention. Multiple intentional replies need distinct explicit slots. This does not deduplicate arbitrary email, shell, or other external actions.

If crash-safe task execution is required, it needs an additional durable work/completion protocol or harness support. Neither this proposal nor #151's local delivery inbox establishes that guarantee by itself.

## Source and startup boundaries

The checkpoint is the next unread source position, stored without numeric precision loss. Source records include outgoing messages and control records. The server may commit progress across a validated contiguous prefix containing no incoming message, but never past an incoming message still awaiting ACK. Otherwise outgoing traffic after a pending message could accidentally acknowledge it. Batch identity must use stable source coordinates rather than a new random ID on reconnect.

Initial subscription policy must be explicit. A tail-only activation persists its captured generation and starting position before it reports the route active. Retries of an established activation reuse that position rather than recapturing a newer tail. Messages before successful activation may be excluded by policy; messages after the committed boundary must not be. Newly discovered chats start at their retained beginning, not discovery-time tail, so discovery delay does not lose the first message. Re-enabling a paused route always retains its checkpoint. An explicit replay should create/reset a consumer under a new epoch, not be confused with reconnect.

S2's documented default retention is seven days, and streams can configure infinite retention. The deployment's actual retention has not been inspected. This design must ensure that unacknowledged history remains retained for the supported offline period. A local reference-only journal also cannot recover a message body already gone from S2, but it can preserve evidence that a delivery was pending. The proposed server reservation retains that limited evidence. Range errors and sequence discontinuities must be detected explicitly; a read selector alone must not be assumed to detect every trimmed-prefix gap. See [S2 retention configuration](https://s2.dev/docs/concepts/configs).

Retain the existing stream-incarnation check. Do not reuse old receipt tokens after recreation. Stream deletion/recreation is a lifecycle operation that must also invalidate the consumer generation; an uncoordinated external deletion can only be discovered by source checks. Backing up PostgreSQL and S2 independently can roll progress backward (duplicates) or leave progress ahead of available history (explicit failure). Restore must not silently create a new baseline.

## What this removes and what it costs

This removes the durable local inbox, local receipt history, source/transport checkpoint distinction per receiver, inbox transfers on route changes, and database reset/FFI machinery specifically supporting that inbox. It also removes the need to recover native acceptance by scanning task history merely to decide where to resume S2. Optional memory caches remain disposable.

It retains native adapters, session discovery, authentication, bounded hook execution, worker supervision, stale-binding checks, and retry policy. Some complexity moves to small server transactions rather than disappearing. PostgreSQL gets approximately a reservation and an ACK write per incoming message, plus route changes and any repeat attempts. Larger batches can amortize this later, at the cost of larger replay units. Server unavailability prevents delivery progress; acknowledged offline operation is not supported.

I would keep ordinary receipt status and defer automatic readiness probes, persistent local queue management, and arbitrary out-of-order acknowledgments. A plain offset-only mode could be useful if repeated wakeups are acceptable, but is a weaker default for multiple native carriers.

## Evidence and remaining validation

The accompanying [executable model](server-checkpoint-delivery-model.py) passes 15 tests, including 50,000 randomized state transitions across 100 seeded traces. It checks contiguous progress, lost ACK responses, duplicate reservations, delayed ACKs, pause, handoff, retry budgets, filtering, and startup boundaries. It also demonstrates that a native write can finish after handoff: duplicates are an expected outcome, not hidden by the assertions.

The model assumes atomic server transitions, authentic tokens, and cooperative acknowledgment semantics. It does not implement PostgreSQL concurrency, cryptography, source retention, authentication, native adapters, network cancellation, or deployment behavior, and is not a proof of liveness or exactly-once execution.

The next useful implementation slice is one chat, one message at a time: real PostgreSQL reservation/ACK transactions, the existing S2 source reader, and one native adapter. Required fault tests are two API processes racing a hook and worker, killing the receiver on either side of native submission, losing ACK responses, delayed submission during forced handoff, S2 trim/recreation, and session restart without any local delivery database. Validate actual harness ACK behavior and reply-slot idempotency before extending to many chats.

Implementation inspected: [#151 ingest](https://github.com/tonyf/yello/blob/eec2e9308756567065e2231b469554bdb069dfbc/packages/cli/src/lib/delivery/journal-ingest.ts), [source reader](https://github.com/tonyf/yello/blob/eec2e9308756567065e2231b469554bdb069dfbc/packages/server/src/features/delivery/source.ts), [reply actions](https://github.com/tonyf/yello/blob/eec2e9308756567065e2231b469554bdb069dfbc/packages/cli/src/lib/delivery/actions.ts), and [#120 stack's server route reservation](https://github.com/tonyf/yello/blob/b6194b20d4f4d32fe348ac2e31ef845e4163626b/packages/server/src/features/events/routes.ts).
