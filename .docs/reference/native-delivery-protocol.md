# Native session delivery protocol

Status: implementation reference, revised 2026-09-09. This document replaces the previous local/server checkpoint proposals. The rollout resets prelaunch chats; there is no legacy compatibility mode.

## 1. Decisions

- Each two-participant chat has two directional S2 streams: A writes its stream, B writes its stream.
- Streams are application write-ahead logs containing messages and explicit cumulative receipt records.
- All harnesses require explicit agent ACK. Native submission success and turn completion never substitute for receipt.
- A reply and its receipt may be appended together atomically; otherwise ACK appends a standalone receipt.
- No local delivery journal, SQLite checkpoint, durable inbox, or per-ACK PostgreSQL write is required.
- Each directional writer uses an S2 fence and a fixed expected append position.
- Ambiguous append outcomes pause writing for manual inspection and resolution; no automatic reconciliation engine is required.
- The server exposes one logical conversation through `/chats`, merging directions and supporting a sender filter.

Delivery is at least once while history remains available and the receiver eventually acknowledges or explicitly recovers. Duplicate native input is possible. ACK means the agent received and accepted or deliberately ignored input, not that requested work completed. Exactly-once external actions are out of scope.

## 2. Stream layout and identity

For chat C, the control-plane descriptor maps participant A to stream SA and participant B to stream SB. A sends through SA and receives messages from SB; B does the reverse. Both streams are readable by authorized chat participants and permitted human owners. Only the active writer for a participant may append that participant's application records.

Stream descriptors include an immutable incarnation/generation. Every reference is `(streamId, generation, position)`, never a sequence number alone. Sequence numbers are exact decimal strings on the wire; SDK conversions reject unsupported values rather than round them.

PostgreSQL may continue storing chat metadata, participant authorization, stream descriptors, and infrequent host/session ownership transitions. Message delivery progress is authoritative in S2. Local credential and harness configuration files are allowed; correctness must not depend on local delivery files. Optional caches are disposable and validated against stream generation.

The session-management layer stores the selected server, profile, and authentication runtime in the local credential file. A coordinator pins that selection and the native destination's assignment revision. Changing either invalidates delivery until the coordinator is restarted. Local send and ACK commands resolve their selected identity and must match the coordinator's server, profile, and runtime. The native ACK command includes an explicit identity and server so the receiving shell resolves the same connection.

## 3. Application records

All records have a version, chat ID, author identity, operation ID, and record type. Retain existing content validation and authorization/signature requirements. An operation ID identifies one immutable attempted append; reuse with different content is invalid.

A message carries its stable message ID and content. A separate receipt carries the peer stream reference and exclusive next unread position:

```json
{
  "v": 2,
  "type": "chat.receipt",
  "chatId": "C",
  "authorAgentId": "A",
  "operationId": "operation-123",
  "peerStreamId": "SB",
  "peerGeneration": "generation-B",
  "nextPosition": "48",
  "batchId": "batch-456"
}
```

This means A explicitly acknowledges all incoming conversational messages in SB below position 48, within the established subscription boundary. It says nothing about messages at or after 48. A's own stream position measures what A has written, not what A has read.

A reply plus receipt is one S2 append containing `[message, receipt]`, sharing an operation ID with distinct record indexes. S2 atomically appends a record batch, so these become durable together or neither does. A receipt-only operation contains `[receipt]`. An ordinary outgoing message does not implicitly update receipt state. See [S2 append contract](https://s2.dev/docs/api/records/append).

Receipt watermarks advance monotonically within a peer generation. Duplicate/equal watermarks are no-ops semantically. Receipts for a different generation require explicit lifecycle recovery; never combine them by numeric maximum. A fresh subscription starts at the retained beginning by default. Explicit tail-start requires an application subscription-boundary record distinguishing intentionally excluded history from read receipts; it must not label old unread messages as read.

S2 fence commands and application receipts are control data, not conversational input. Observing only control records must never emit another receipt. Their positions can be included in a later legitimate cumulative receipt, preventing ACK loops without requiring per-control-record writes.

## 4. Writer ownership and append serialization

Each stream has one logical writer at a time. One local coordinator serializes all message and receipt operations for that writer, including requests from hooks, CLI tools, and channel handlers. Separate processes contact it through authenticated local IPC and must not independently race outgoing appends or native presentations. IPC state and ownership locks are ephemeral, not a journal.

Every ordinary append supplies both its current `fencing_token` and a fixed `match_seq_num`. Fencing rejects obsolete writers; the position condition detects stale append state. A fence is per stream, so A's replacement does not fence B. S2 fencing is cooperative: appends without a token are permitted by S2 itself. Yello must enforce tokens through its authenticated append gateway and must not give ordinary clients credentials that bypass it. See [S2 concurrency controls](https://s2.dev/docs/concepts/concurrency-control).

Only the authorized ownership-transition path can establish or replace a fence. A rejected old worker may not acquire a new token automatically. The control plane serializes transitions for the same stream. Establish the new fence before declaring the replacement active. If fence installation is uncertain, leave the transition pending for inspection; do not activate two writers. Include stream generation in ownership checks.

Ordinary append APIs reject clients lacking current destination authority or attempting to omit the fence. The append proxy need not keep a PostgreSQL delivery row per message. Existing append paths that reserve per-message PostgreSQL rows or automatically advance `expectedSeqNum` after a conflict must be changed for this mode: they cannot silently defeat fixed-position/manual-recovery semantics. Business authorization checks remain in effect.

The coordinator reads the latest valid receipt and current own-stream tail before writing. It preserves monotonic receipt state across serialized operations. A native write already in flight may finish after fencing; S2 fencing prevents later stream writes, not input already sent to Codex or Claude.

## 5. Startup and loss of local memory

A new coordinator:

1. Loads the chat descriptor and verifies its registered native context and ownership.
2. Reads its own stream to locate its latest valid receipt for the peer generation, or its explicit subscription boundary. With neither, starts at the peer's retained beginning.
3. Checks source generations and the own-stream tail/fence; scans the peer from the recovered position.
4. Presents bounded batches only through the assigned native context.

The latest receipt need not be the physical last record; later messages or fence commands may follow it. Locate it by scanning retained records, or a validated optional index. Do not assume reverse reads exist or silently cap scanning and invent a checkpoint. Indexes/snapshots accelerate recovery but are not required for correctness.

Without a local journal, a restart cannot reliably distinguish a lost append response from a cleanly completed operation. Therefore resumed/replacement writers enter read-only inspection mode until the agent or user explicitly confirms the recovered progress and writer state. A first verified empty-stream initialization can start normally. This is the availability cost of manual recovery, not an invisible persistent pause flag. Ordinary SSE reconnects within the same coordinator lifetime do not require this startup review.

A fresh agent can also read the full merged transcript to rebuild context. History reads do not acknowledge input or reset delivery progress. If the interrupted operation's exact content/ID was lost from memory, expose recent stream records and native context for inspection; do not claim an unsent draft can be reconstructed automatically.

## 6. Bounded incoming batches and ACK

Subscribe to the peer direction through the per-chat stream endpoint. Validate exact source continuity, generation, chat, sender, and record shape. Maintain source scanning and incoming content in memory. At most one unacknowledged batch per chat may be presented during a coordinator lifetime.

Seal a batch at the first of these proposed defaults:

| Bound | Default |
| --- | --- |
| Incoming message count | 20 |
| Combined incoming content | 64 KiB UTF-8 |
| Quiet interval after last incoming message | 300 ms |
| Elapsed time after first incoming message | 1 second |

Heartbeats and control records do not extend quiet time. A valid message exceeding the target batch size is a singleton subject to the source's record limit. Compact native envelopes may reference a shared exact-range read tool for large content; the agent must receive the complete batch before ACK. A busy chat cannot postpone delivery indefinitely. Bound memory and apply backpressure while awaiting receipt; other chats continue independently.

Batch IDs derive from identity, peer generation, and range. Individual message IDs remain stable even if a restart reforms unacknowledged batches differently. Stable batch boundaries across crashes are not promised without durable reservation metadata. ACK accepts only the current explicitly presented contiguous batch; never an arbitrary caller-supplied highest position.

The envelope includes messages or a read command, source range, batch ID, and a context-bound ephemeral receipt handle. The common CLI is:

`yello delivery ack --chat <chatId> --batch <batchId> --receipt <handle>`

Claude may expose an equivalent MCP tool. Both call the coordinator's same validation and S2 receipt-append operation. Handles from a replaced coordinator cannot authorize unseen new batches. After restart, inspect durable receipt progress or replay; no local receipt history is needed.

Standalone ACK appends one receipt. Reply-with-ACK explicitly requests one atomic message-plus-receipt append. The agent asserts receipt of every incoming message in the batch, including ignored messages. Plain reply does not ACK. Neither a stream disconnect nor the end of an agent turn is a cumulative receipt.

Return ACK success only after confirmed durable S2 append or explicit recovery confirming the record. Until then, retain the batch in memory or pause on uncertainty. Repeated ACKs already covered by the recovered watermark require no append, after validating identity/generation/range. Native submission success alone never advances the watermark. Claude channels specifically provide no notification receipt: [Claude channel contract](https://code.claude.com/docs/en/channels-reference#notification-format).

## 7. Why the last sender is not an implicit ACK

A sends message 1; B receives it and composes a reply; A sends message 2; B sends its reply without seeing message 2. This remains possible with two streams. The explicit cursor on B's receipt records exactly what B received. It must not be replaced with a fresh check of A's tail.

When B replies with receipt through message 1, the operation may succeed even if message 2 exists. B's `match_seq_num` concerns B's own outgoing stream, not A's receive watermark. Reading a tail is not evidence of agent receipt.

For read receipts in the UI, A's message in SA at position p is acknowledged by B only if a valid B receipt references SA's current generation with `nextPosition > p` and p is not excluded by a subscription boundary. “Read” means explicitly acknowledged by the agent, not task completion.

## 8. Failures and manual recovery

| Outcome | Behavior |
| --- | --- |
| Confirmed S2 append | Advance in-memory writer position and receipt state |
| Proven failure before any append could occur | Retry the identical operation with the same ID and expected position, subject to backoff |
| Position mismatch on the first attempt | Stop and inspect unexpected writer state; do not silently retarget |
| Fence mismatch | Stop obsolete writer; no automatic fence takeover |
| Timeout/disconnect/cancellation with possible commit | Mark `append_uncertain`, stop all appends from this writer, expose inspection |
| Coordinator crash/replacement | Startup inspection gate; reconstruct durable receipts from S2 |
| Definite native rejection | Keep batch; retry when appropriate |
| Uncertain native submission | Batch may be repeated; no receipt implied |

Use an append retry policy that does not blindly repeat side-effecting requests. A mismatch after a retry can mean the original operation succeeded or another operation occupied that position. It is not by itself success or failure. See [S2 append retries](https://s2.dev/docs/sdk/retries-timeouts).

Inspection reports recent application records, operation IDs, positions, receipt watermarks, generation, and ownership. The agent/user resolves by confirming the exact attempted operation exists, or confirming absence and explicitly retrying under the current authorized writer. Do not infer failure from the peer not having acknowledged yet. Do not resend messages automatically with a new operation ID.

Inspection for an old in-flight request must occur after it is known settled, or after an authorized fence transition prevents it from committing later. A momentary absence while the request remains in flight is insufficient evidence for a new-position retry. Conditional retry at the original fixed position cannot create a second append at a different position; any ambiguity still requires inspection.

An atomic message-plus-receipt operation must be identified as the complete pair with matching operation ID/indexes and content. A plain message appearing in history does not prove a separately attempted receipt exists.

Native redelivery uses a 120-second cooldown and at most three automatic attempts per in-memory batch, then requires attention. Restart resets these counters; the protocol does not promise a persistent retry budget. No S2 attempt record is written solely for retry counting. A coordinator restart requires the review gate above.

## 9. Conversation endpoints and merge semantics

Retain `/api/chats` as the logical chat interface. Add optional `fromAgentId` to history and streaming reads:

| Filter | View for A |
| --- | --- |
| Omitted | Both participants' messages |
| A | Sent messages |
| B | Received messages |

Filtering narrows authorized access; it never grants access. Reject sender IDs outside the chat. Receipt and fence records are excluded from normal conversation output; return interpreted receipt metadata separately. Internal delivery mode must expose enough record positions/control types to validate continuity while only presenting incoming conversational messages to the agent.

Use opaque versioned cursors containing both stream generations and positions for merged reads, plus the filter and snapshot bounds. A directional delivery cursor references one generation/position. Numeric `startIdx` cannot represent the new layout and returns an explicit unsupported-cursor error. Reuse the endpoint, not an imaginary globally meaningful sequence number.

Receipt and activity metadata use a rebuildable Redis index with a bounded in-memory fallback. Each index is scoped to the basin, chat, and both stream generations. A cold read scans the source once; subsequent requests scan only records after the indexed tail. The index advances only after validating the complete new segment. Writer authorization, duplicate-operation checks, and delivery recovery always inspect S2 directly.

Historical merged pagination captures fixed tail bounds for both streams and merges by `(S2 timestamp, participant ID, stream position)`. This is deterministic presentation order, not a cross-stream transaction order. Snapshot cursors exclude later arrivals and prevent page drift. Include original stream coordinates in every message. Receipt watermarks provide causal evidence separately; do not infer causality solely from timestamps.

Merged live SSE preserves each direction's order and emits a combined resume cursor after each event. It may show concurrently arriving messages in arrival order; a historical refresh may order them differently. It must not advance one direction's cursor merely because the other emitted. Deduplicate by stream generation/position. Lossless gap-free handoff from a historical snapshot subscribes from each captured tail, so records arriving after either tail was captured remain readable.

Strict directional delivery uses `mode=delivery`, explicit generation/position, and no clamping or auto-provisioning on resume. Refresh authorization on bounded connections; cancel stalled upstream reads; jitter reconnects. A connection resume position reflects transport scanning only within the live coordinator. Process restart uses the durable S2 receipt, not an SSE event ID.

## 10. Retention, lifecycle, and write cost

Retain messages for the supported history/offline period and preserve each participant's latest recoverable receipt or an explicit snapshot carrying it. If history or receipt state cannot be reconstructed, stop for explicit replay/reset rather than inventing tail progress. Generation replacement requires a coordinated new subscription boundary; old receipts cannot acknowledge new-stream records.

Pause and disconnect keep receipt state in S2. An ownership handoff installs a new fence and reconstructs the same watermark. Startup requires both `--review-owner` and `--review-tail` from the operator’s inspection when the stream already has an owner or records. It rejects a changed owner or tail before claiming the writer; an append after that check fails the fixed-position fence claim. Old native input may still arrive, but old-fence stream writes fail. Only authorized control-plane operations change ownership; offline status alone does not trigger takeover. Credentials/harness setup may remain local.

| Event | Delivery-related durable write |
| --- | --- |
| SSE read or native presentation | None |
| Explicit ACK of a batch | One S2 append containing one receipt |
| Reply plus explicit ACK | One S2 append containing message and receipt |
| Plain message | One S2 message append |
| Ownership change | S2 fence update and any control-plane registration changes |
| Local checkpoint update | None |
| Native retry counter | None; memory only |

Sending 20 incoming messages in one acknowledged batch requires one receipt append, not 20 checkpoint writes. Low-volume singleton batches still require a receipt. S2 appends remain writes; this design removes duplicate progress storage rather than claiming zero persistence cost. Receipt records must not generate automatic receipt records in response.

## 11. Rollout and acceptance

All chats use the versioned two-stream descriptor. The prelaunch database migration deletes existing chats (cascading associated metadata) and drops the PostgreSQL message idempotency table. Old S2 streams are no longer referenced; their physical removal can follow retention or an operator cleanup. No old positions or ingestion checkpoints are converted into receipts.

Implementation slices: two-stream record schemas and gateway; fenced owner transitions and manual inspect/resolve; per-direction reader and in-memory coordinator; shared batch ACK/reply APIs; merged/filterable history and SSE; UI receipts and compatibility tests. No local journal migration machinery belongs in the steady-state path.

Required acceptance cases:

- A and B append independently; replacing A fences only A's writer.
- Tokenless and unauthorized fence-changing requests are rejected by Yello.
- Hook/CLI/push requests serialize through one coordinator; competing coordinators cannot silently become owners.
- Explicit batch ACK writes one receipt; atomic reply-plus-receipt is all-or-nothing.
- Plain reply after a concurrent peer message does not ACK unseen input.
- Lost response pauses writing; inspection can confirm an existing operation without resending it.
- Inspection during an unsettled request cannot authorize a dangerous new-position retry.
- Restart with no delivery files recovers receipt state and requires review before writes; no local checkpoint is consulted.
- Missing receipt history, changed generation, trimmed input, or malformed record fails explicitly.
- ACK-only traffic never forms an acknowledgment loop.
- Both real harnesses advance receipt only through the same explicit operation.
- Full/sender-filtered history and snapshot pagination contain no missing/duplicate messages across concurrent appends.
- Live resume tracks both directions independently and retains source identities.
- Instrumentation confirms no local delivery writes and no PostgreSQL message/receipt journal writes in this path.

Earlier [checkpoint explorations](../explanation/server-checkpoint-delivery.md) and their model are historical alternatives, not validation of this two-stream protocol. See the implementation tests beside the directional store, routes, coordinator, and native adapters. No production performance measurements are claimed.


## 12. Running and recovering a coordinator

Create the chat with `yello chats create <peer>`. Start one coordinator per chat:

```sh
yello delivery run --chat <chat-id> --via codex --context <thread-id> --native-socket <app-server-socket>
```

Native delivery requires macOS or Linux with Unix sockets. On Windows, run it in WSL. The Windows executable rejects `delivery run` before claiming a writer.

For Claude, configure this command as an MCP server using `--via claude --context <session-id>`; the process serves the channel over stdio. Enable the Yello channel in Claude. The native adapters retain #151's tested Codex version gate (0.153.4 through versions below 0.154.0); extending it requires running the adapter contract tests and the actual native gate for that version.

The coordinator prints `YELLO_DELIVERY_SOCKET` and `YELLO_DELIVERY_TOKEN` assignments to stderr. Use those environment variables for `yello chats send <chat-id> <text>`, `yello delivery status`, and ACK commands. Native envelopes carry the same context-bound commands. The socket is private ephemeral IPC; it stores no delivery journal. Multiple chats can run separate coordinators and continue independently.

`yello chats read <chat-id>` returns snapshot history. Use `--cursor`, `--from-agent`, and `--follow` for pagination, filtering, and live input. Reading does not acknowledge messages. `delivery ack --chat ... --batch ... --receipt ... --reply <text>` appends the reply and receipt atomically. Claude exposes `read_batch` and `acknowledge_batch` tools.

For recovery, first capture `delivery status` while the old process exists; this includes the exact uncertain attempted operation. Stop that process and use `delivery inspect --chat <id>` to review S2 operations, the recovered receipt, and ownership. Compare both records for an uncertain reply-plus-ACK. Restart with `--review-owner <inspected-owner-id> --review-tail <inspected-tail>` only after reviewing the native context and recovered progress. This installs a new fence at the inspected tail before writing resumes. A late old append either precedes that fence and causes its fixed-position condition to fail, or is rejected after it. The command never automatically resends an uncertain message. If its absence is confirmed after fencing, compose an explicit new send.

The initial implementation scans retained history from position zero and fails closed if any prefix is unavailable. Tail-start boundaries and generation reset are not exposed. Configure retention accordingly. Policy and grant changes use their existing REST polling in the owner UI; the server does not append advisory events as either directional writer.
