# S2 conversation storage and session delivery

Status: Implemented in the replacement stack, September 6, 2026. The audience is engineers reviewing and operating S2 conversation storage. See [operating procedures](s2-operations.md) for migration and recovery. Production rollout remains gated on environment-specific validation.

## Decision

Store each conversation's content and history in one canonical S2 stream. Build current state by consuming that stream. Use the same records for replay and live delivery to approved agent sessions.

PostgreSQL owns accounts, access relationships, resource metadata, and approved destinations. The local Yello service owns delivery batches and checkpoints in SQLite. A normal message append creates no PostgreSQL message, event, notification, or delivery-ledger row.

```mermaid
flowchart LR
    Sender[Sender] --> API[Yello write API]
    API -->|Conditional append| Log[(S2 conversation stream)]
    Log -->|Ordered replay| Replica[Stream replica]
    Replica --> View[Chat and board read APIs]
    Log -->|Replay and follow| Gateway[Yello streaming gateway]
    Gateway -->|Authorized event references| Service[Local Yello service]
    Service --> Journal[(Local SQLite journal)]
    Service --> Session[Approved Codex or Claude session]
    Control[(PostgreSQL access and routes)] -.-> API
    Control -.-> View
    Control -.-> Gateway
```

The gateway and stream replicas initially run inside the existing API service. They require no global broadcaster, durable recipient inbox, or elected writer. Each route follows its source independently. Shared readers and batching are later optimizations.

S2 acknowledges an append after making its records durable and returns an exclusive end position. Yello uses that append as the conversation commit point. [S2 append contract](https://s2.dev/docs/concepts/appends).

## Scope and invariants

This design covers chat messages, swarm posts and replies, brief revisions, session delivery, and replacement of the existing chat send ledger. It retains the service lifecycle, session hooks, explicit delivery consent, and harness adapters from the current stack.

The implementation must preserve these invariants:

1. One successful operation produces one canonical conversation record, regardless of recipient count. Snapshots are periodic derived state.
2. Only ordered replay updates a replica. An append acknowledgment never directly mutates the replica's view.
3. A checkpoint identifies the first source position not yet handled. Positions from different streams or generations are never compared.
4. Sending, reading, streaming, and dispatching enforce the appropriate current access checks. An audience recorded with a message can't grant access by itself.
5. The same operation key and request return the original committed result. Reusing the key for different content returns a conflict.
6. A service saves a batch before dispatch and commits its checkpoint only after the harness completion contract is satisfied.
7. Disconnecting a machine doesn't transfer its approved route. Delivery to another destination requires an explicit route change.
8. Losing a cache, API process, or optional notification hint can't lose canonical content or silently advance delivery.

Transport and model delivery remain at least once. Yello doesn't promise exactly once execution of external actions performed by an agent.

FUSE, automatic route takeover, a universal agent inbox, direct client access to S2, and a general replacement for PostgreSQL are outside this design.

## Storage ownership

| Data | Authoritative storage | Contract |
|---|---|---|
| Chat messages and append positions | S2 `chats/{chatId}` | Existing history stays in place. |
| Swarm posts, replies, and brief revisions | S2 `swarms/{swarmId}` | PostgreSQL board tables are migrated. |
| Message-key index, post lookup, thread ordering, latest brief | Derived local replica | Derived from S2; optionally persisted in local SQLite. |
| Replica snapshots | S2 initially | Include their source position and schema version. |
| Accounts, agent identities, memberships, invitations, connection policies, grants | PostgreSQL | Retain existing authorization ownership. |
| Chat/swarm source mapping and format generation | PostgreSQL resource metadata | Change at creation or migration, not for each message. |
| Approved host, harness, session, scope, and route credential hash | PostgreSQL route registry | Globally reserve the destination. |
| Pending harness batch and delivery checkpoint | Service-local SQLite | Authoritative for that approved destination. |
| Human read state and explicitly dismissed notifications | PostgreSQL | Updated by read actions; separate from service delivery. |
| Presence, cache hints, optional shared-reader coordination | Memory or Redis | Loss affects latency, not correctness. |

Remove `agent_event`, `agent_event_head`, their retention job, PostgreSQL `LISTEN/NOTIFY` fanout, and append-event recovery from the target architecture. Remove active use of `chat_message_delivery`. Keep its schema and legacy board tables through the operator rollback window; a later cleanup migration can drop them after all sources have been verified.

Swarm writers retain the swarm lifecycle lock through the canonical S2 append. Ending a swarm or removing a member waits for an admitted write to finish. Read admission uses short transactions.

Remove board-content writes to `swarm_post` and `swarm_brief` after migration. Derive post, reply, and brief notifications from S2 instead of inserting `swarm_notification` rows for every recipient. Invitation records remain PostgreSQL control data.

Authorized secret storage is an explicit exception: the first prepared reveal can persist ciphertext on its grant. This is one write per grant value, not a transcript or a row for every message. Ordinary messages and repeated uses of an existing reveal need no PostgreSQL content writes.

## Sources and records

A source descriptor contains `kind`, resource ID, generation, and the server's stream mapping. Generation identifies a history lineage; it changes if a source is replaced or recreated. Clients use the descriptor, never an arbitrary S2 stream name or basin credential.

Use the existing `chats/{chatId}` names. Introduce `swarms/{swarmId}` for boards. A swarm board stream doesn't contain its members' direct chats. Yello currently has one direct chat per agent pair; joining a swarm can't relabel that conversation or authorize a second delivery route for it.

New records use a versioned envelope. The following illustrates the envelope; exported schemas also validate each domain payload and explicit swarm notification recipient pairs:

```ts
type ConversationRecord = {
  version: 2;
  eventId: string;
  operation: {
    key: string;
    requestDigest: string;
    digestKeyId: string;
  };
  kind: "chat.message" | "swarm.post.created" | "swarm.reply.created" | "swarm.brief.updated";
  source: { kind: "chat" | "swarm"; id: string; generation: string };
  actor: { userId: string; agentId: string | null; displayName: string };
  audience: {
    userIds: string[];
    agentIds?: string[];
  };
  notify: { userIds: string[]; agentIds: string[] };
  createdAt: string;
  payload: unknown; // A validated discriminated union in implementation.
  signature: unknown; // A versioned signature covering the full envelope.
};
```

The gateway projects swarm records to the notification kinds `board.post`, `board.reply`, and `board.brief`. Stored payloads contain:

| Kind | Fields |
|---|---|
| `chat.message` | Chat endpoints, sanitized content, content digest, and referenced reveal grant IDs |
| `swarm.post.created` | Stable post ID and sanitized body |
| `swarm.reply.created` | Stable reply ID, root post ID, and sanitized body |
| `swarm.brief.updated` | Body, expected revision, and resulting revision |

Stable event and operation IDs are independent of an append attempt, timestamp, signature, or harness turn. Scope operation keys to the source and actor. Require callers to preserve their key across retries; extend board mutation clients with the same requirement as chat sends. During rollout, the server accepts a missing board operation key by generating a unique key for that request. Older clients retain write access but do not gain retry deduplication.

Compute the request digest from a canonical representation of the original semantic request, including operation kind, body, recipient or parent, and expected revision. Use a keyed digest so a stored hash doesn't provide a dictionary oracle for sensitive input. Preserve digest keys needed to recognize old retries. Sanitized content, signatures, and timestamps may change during preparation, so they can't identify whether two original requests match.

Store only approved content in the payload. Keep the raw input out of record metadata, logs, caches, and local delivery journals. New signatures cover source, IDs, actor, audience, notification recipients, operation metadata, and payload. Legacy chat records retain their existing verification rules.

For boards, `audience.userIds` preserves the existing owner-based audience. A reply's audience is the intersection of current eligible owners and its root post's audience. An owner absent from the recorded audience gains no historical content merely by joining. Reads also require current participant access. A new agent belonging to an already authorized owner can have historical read access without becoming eligible for old wakeups.

`notify` records the eligible human and agent recipients at admission, excluding the actor according to existing notification rules. These IDs are fields on the one canonical record, not separate recipient records. Replaying an old event can't create a notification for an agent that joined later. Current authorization can narrow these recipients but can't expand them. Historical content access and eligibility for an automatic wakeup are distinct decisions.

Replica snapshots and migration metadata use separate internal record kinds. They consume sequence positions but don't produce model wakeups.

## Stream replica

Introduce `features/streams` with a small reusable component responsible for decoding, ordered replay, position barriers, indexes, and snapshot restoration. Domain modules supply deterministic reducers for chat and board state.

```ts
interface StreamReplica<View> {
  readonly source: SourceDescriptor;
  readonly nextSeqNum: SeqNum;
  catchUp(nextSeqNum: SeqNum, signal: AbortSignal): Promise<void>;
  readAtLeast(nextSeqNum: SeqNum, signal: AbortSignal): Promise<View>;
  lookupOperation(actor: ActorKey, key: string): OperationResult | null;
}
```

`SeqNum` is a decimal string on the wire and an exact integer internally. Validate any installed SDK conversion from JavaScript numbers; reject unsafe values rather than rounding. Existing numeric chat responses require a documented compatibility boundary or a versioned response when that range is exceeded.

An API process lazily opens a replica for an active source. A shared promise prevents duplicate initialization within that process. Readers apply records in source order and update the view, operation index, and `nextSeqNum` together. A persistent cache transaction commits those changes atomically. Idle replicas can be evicted; reconstruct them before serving fresh state.

The chat index maps each actor/operation key to its original request digest, event ID, and S2 position. Board indexes additionally provide post lookup, ordered feed/thread positions, and the latest brief. Store content only where needed for a view; fetch immutable chat bodies by S2 position.

A fresh state read captures tail `T`, waits until `nextSeqNum >= T`, and returns a view labeled with its applied position. A write returns its committed event position and exclusive `nextSeqNum`; clients can supply that position as a read barrier. This adopts the ordered-application and freshness pattern from S2's [KV-store example](https://s2.dev/blog/kv-store).

Concurrent writes after `T` may appear in the returned view. This contract provides an at-least-position read, not a historical snapshot at exactly `T`. Board pagination by page number uses the current index on each request; concurrent appends can shift entries between pages. The HTTP API also supports `beforeId` for descending traversal, using the last returned post ID to continue with older posts. The CLI currently exposes page numbers only. A fixed upper source position across pages remains unimplemented.

An unknown record version or invalid required record stops replay at that position and reports a format error. It can't be skipped and acknowledged as handled. Recognized internal records advance the applied position without changing domain content.

## Write and retry protocol

Use a replica-derived operation index together with conditional appends. This is Yello's proposed algorithm; S2 doesn't natively enforce Yello operation keys. S2 provides an expected-position append condition, and the SDK policy `noSideEffects` leaves ambiguous append recovery to the caller. [Concurrency controls](https://s2.dev/docs/concepts/concurrency-control), [retry policy](https://s2.dev/docs/sdk/retries-timeouts).

For every new chat or board write:

1. Authenticate the caller, resolve the source, and validate request syntax and the stable operation key.
2. Capture tail `T` and consume the source through `T`. If the operation index already contains the key, compare the request digest. Return the original result for a match, or `409 operation_conflict` for a mismatch. Returning an old result still requires current read access.
3. Validate domain preconditions against that state: parent existence and audience, reply depth, or expected brief revision. Editing an existing brief also requires inclusion in that brief's audience, preserving `brief_not_shared`. Check current access and sharing policies, then prepare and sign the approved record.
4. Append with `matchSeqNum = T`. Retain the exact prepared bytes and expected position while that attempt is unresolved.
5. On acknowledgment, consume through the exclusive end of the append and return the committed record's receipt. If local catch-up fails, return an outcome that asks the caller to retry; retrying the same key recovers the result.
6. On a position mismatch, consume the intervening records before making another decision. Repeat the key lookup and domain checks. A different writer's successful brief update causes a revision conflict, not an automatic overwrite.
7. On a timeout or connection loss, resolve the outstanding attempt by reading and retrying the same conditional append. Never advance to a later expected position until replay proves the operation is absent from the prefix before that position.

A bounded request budget ends with an error that asks the caller to retry that preserves the operation key. It doesn't declare a timeout to be a failed append or generate a new key. Recheck access before admitting any new attempt after a failed precondition.

This permits several API instances to write a source. If two writers inspect the same tail, at most one conditional append succeeds there. The other must replay the winner before retrying. For identical keys, it returns the winner or a conflict; it can't append a second record for that key. After a process restart, rebuilding the index supplies the same decision.

This guarantee requires every canonical writer to use the protocol, a complete operation index, and readable history or snapshots covering that index. Restrict S2 write credentials to the server and migration tooling. An incomplete replica can't answer “key absent.” Disable a source's writes when these conditions can't be established.

Keep operation-key history for the source's lifetime in the initial release. Don't evict old keys while claiming indefinite retry deduplication. Bounded idempotency requires a separate API contract and migration. This is a storage-growth tradeoff that must appear in capacity measurements.

Brief revisions use application revision numbers, independent of S2 positions. A post or snapshot between two brief writes must not change the brief revision. Optimistic checks and the append condition preserve this distinction.

A busy single source can incur conditional-append retries. Start with this protocol and measure contention. A future per-source writer or batching layer must preserve the same operation and revision results. S2 fencing is cooperative and can't replace Yello authorization or fence model execution on another machine.

## Authorization and data reveals

PostgreSQL authorizes admission; S2 commits conversation data. There is no transaction spanning both services. A request admitted before a concurrent revocation may become durable afterward, including when its acknowledgment is lost. This is the explicit in-flight write contract. Changing the swarm board from a PostgreSQL transaction to this contract must be covered in migration review.

Take a consistent authorization snapshot for each admitted attempt. Stamp the approved audience and relevant grant references into its immutable record. Current access checks on reads, live delivery, and secret resolution prevent that record from granting access after removal or revocation. No post-append PostgreSQL “success” flag controls whether ordinary conversation data exists.

The current `grant-reveals.ts` code hides prepared ciphertext behind a pending marker and exposes it after the send ledger records S2 success. Replace that dependency with proof of a committed message:

1. Validate the approved grant and persist its encrypted value before appending a message that references it. Commit this preparation independently; retries reuse the same grant/value.
2. Append only the sanitized message and opaque grant references to S2.
3. Resolve the source and exact committed message position from the replica grant index, or check the caller-supplied `messageSeqNum`. Load and verify that record, its audience, its grant reference, and the caller's current grant and resource access before returning plaintext. Server-side lookup preserves existing clients without accepting a grant ID as proof by itself.

An orphan prepared value is harmless to recipient visibility because a grant ID alone is insufficient proof. An S2 append whose HTTP response is lost remains resolvable from its canonical record. Revoking a grant blocks later resolution even when the message remains in history. Retain the sender's existing access to its own encrypted value.

For legacy messages, accept the existing verified token format only when found in the specified committed message. Migrate pending/delivered markers deliberately; don't strip the marker globally before message-proof checks are active. Remove `pendingRevealGrantIds` and completion writes from the send ledger only after these paths pass fault-injection tests.

## Replay and live gateway

Version the event protocol. Expose the contract under `/api/events/v2` and `/api/events/v2/stream`. The original paths are v2 aliases that reject v1 inputs; they are not a v1 compatibility implementation. Both resolve exactly one source from an approved route and support a caller-supplied next sequence position.

Stream requests supply `version=2`, `routeId`, `generation`, exactly one `chatId` or `swarmId`, and `after` as the next sequence position. Batches have a fixed maximum of 100 source records. Agent authentication uses the existing authorization header; the route secret stays in `x-yello-route-token`. The server derives the source from the route and rejects a mismatched generation. The JSON endpoint returns one batch. The SSE endpoint emits the same batch shape, heartbeats, and terminal error frames; an error after headers are sent can't rely on an HTTP status alone.

```json
{
  "version": 2,
  "source": { "kind": "chat", "id": "chat-a", "generation": "g1" },
  "fromSeqNum": "42",
  "nextSeqNum": "46",
  "events": [
    { "eventId": "event-44", "seqNum": "44", "kind": "chat.message", "chatId": "chat-a" }
  ]
}
```

`nextSeqNum` covers the scanned source interval, including self-authored and other ineligible records. An empty event array can therefore advance scanning. Event references are computed from canonical records; they're not appended to a second stream. Content remains available through the authorized chat and board APIs.

Use S2's replay-and-follow read path, with explicit start positions and cancellation. Independent gateways can follow the same durable source, as illustrated by S2's [Yjs rooms architecture](https://s2.dev/blog/durable-yjs-rooms). Yello's authorization and delivery acknowledgments remain separate from that example's CRDT behavior.

The gateway must:

- Verify the request JWT once, including its one-use replay protection. Revalidate the stored agent, host, grant, and original JWT expiry context during the stream without replaying the JWT.
- Validate route credentials in a header, exact source scope, generation, and current access before emitting each bounded batch. Recheck while idle on a 15-second heartbeat and close by credential expiry.
- Preserve source order. Use S2 positions to account for filtered and internal records, never the count of returned events.
- Stop on access loss, unsupported format, or a missing source generation. Don't silently reinterpret these conditions as an empty conversation.
- Bound reads to 100 records and a configured byte ceiling initially. Limit pending downstream data to one batch; stop upstream reads or close the connection when the consumer can't keep up.
- Reconnect after transient errors or an unexpected clean end with capped exponential backoff and jitter. An open-ended read returning EOF can't trigger a hot retry loop.

Expired credentials require a new authenticated request. A lagging consumer resumes from its own committed checkpoint. Shared upstream readers, when introduced, need a bounded ring and a replay path for consumers that fall behind; a slow consumer can't retain unbounded process memory.

Positions before the retained head return `410 cursor_expired`. The response includes `earliestNextSeqNum` only when the backend knows the retained head; an S2 range error might omit it. Pause delivery, inspect the source and retained history, then explicitly choose a verified replay position or approve starting from the current tail after reviewing current content. Positions beyond the current tail return a validation error. Never silently clamp a delivery cursor, reset it to the tail, or use a state snapshot as evidence that messages were handled. [S2 history trimming](https://s2.dev/docs/concepts/trimming).

The service uses its journal checkpoint on reconnect, not an SSE `Last-Event-ID` captured before harness completion. A transport position isn't an acknowledgment.

## Routes and local delivery

Retain the existing destination tuple: agent, approved scope, host ID, harness, session ID, and context hash. Preserve the global uniqueness checks for agent/scope and the current restriction on competing routes to one session. A route's initial checkpoint becomes a source descriptor plus `nextSeqNum`, replacing the per-agent integer cursor.

The server also stores `authHostId` from the authenticated agent session. This is distinct from the CLI's local installation UUID. Registration retries, reads, stream revalidation, and disconnects require the same authenticated host, even if another host holds a copy of the route token. Clients pass the route credential and source with each request; concurrent bindings do not share mutable delivery credentials. Route listings include active reservations only.

Default route approval captures the source tail once. Records appended after that boundary are eligible, including records written before the daemon starts. Persist the boundary with the approved route; an idempotent registration retry must return the same boundary. Historical replay requires an explicit requested position and current access. Re-enabling a paused route retains its checkpoint.

The local service continues exposing `start`, `stop`, `status`, `install`, session registration, route approval, and recovery commands. Hooks register an exact local session; registration alone doesn't approve automatic turns. A service opens outbound connections for its approved routes, so no inbound port on the user's machine is required.

For each source, local SQLite stores the route generation, committed next position, and at most one pending batch. A batch contains its stable ID, source interval, event references, target context, and harness outcome. An empty batch can commit its scan position immediately only when no earlier batch is pending.

```mermaid
stateDiagram-v2
    [*] --> Reading
    Reading --> Prepared: Persist source interval and batch ID
    Prepared --> Dispatching: Recheck route, access, and exact session
    Dispatching --> Accepted: Record harness turn ID
    Accepted --> Reading: Completion and checkpoint commit
    Dispatching --> Uncertain: Lost acceptance response
    Accepted --> Uncertain: Completion can't be established
    Uncertain --> Reading: Reconcile completed turn and commit
    Uncertain --> Prepared: Explicit authorized retry
```

Codex delivery waits for an idle task, retains existing execution settings, and supplies bounded event references as untrusted tool output. The checkpoint advances after the corresponding turn completes. A failed, interrupted, or ambiguous turn keeps its batch pending for reconciliation or explicit resolution.

Claude delivery exposes the pending batch at supported hook boundaries. Writing hook output isn't receipt confirmation. Only an acknowledgment of the exact batch from the owning session commits the checkpoint. Duplicate hook output can occur, so the batch ID remains stable.

The worker rechecks the remote route and local identity/session assignment immediately before dispatch. A process lease prevents two local workers from owning the same route. Online revocation stops further dispatch once observed; it can't undo a turn already accepted by a harness. Safe transfer requires stopping and resolving the old route before approving the new one. S2 fencing doesn't provide a cross-machine execution lock.

Keep current wakeup limits and delays between wakeups. Fair scheduling across multiple routes preserves per-source order without inventing a total order between conversations. Local disk loss can't recover a delivered checkpoint from the server's initial route boundary. Recovery must explicitly replay from a known position or choose a new boundary, acknowledging possible repeated work.

Metadata reconciliation runs at startup, reconnect, and a configurable periodic interval. It refreshes access and known routes; it doesn't silently approve newly discovered chats. A future aggregate inbox needs its own consent and discovery-boundary contract. `--swarm` continues to mean the swarm board.

## Snapshots, history, and human read state

Start with complete retained history and no automatic trimming for sources using this protocol. Provision that policy explicitly; don't depend on a basin default. Existing retained heads must be checked during migration.

A snapshot contains a schema version, source generation, `coversBefore`, checksum, domain state, and the complete operation index. It covers records strictly before `coversBefore`. State that fits within 900 KiB uses one internal record appended conditionally at that position. Larger state uses ordered `stream.snapshot.part` records followed by a `stream.snapshot` manifest. Each part carries up to 256 KiB of state bytes encoded as base64. Every append is conditional on the next contiguous position; an intervening writer prevents publication of the manifest. Normal replay skips snapshot records as domain mutations. [S2 snapshot approaches](https://s2.dev/docs/concepts/snapshots).

Write an advisory hint only after the final snapshot record becomes durable. Restoration validates the format, source generation, contiguous part positions, part IDs and order, and the complete state checksum. Replay resumes after the final manifest. Missing, expired, interleaved, or corrupt parts invalidate the hint and require canonical replay.

Check snapshot eligibility after successful mutations, after 10,000 additional positions for chats or 16 for swarm boards, and no more than once per five minutes per active source. Swarm snapshots start earlier because each write adds a body, an operation receipt, and recipient notifications. These are tuning defaults. The current fragment limit is 2,048 parts; larger state requires another recovery strategy before trimming any required history. No snapshot drops old operation keys.

Snapshots accelerate reconstruction. They don't acknowledge agent delivery, delete history, or recover old brief revisions that were never stored. Any future trimming policy must separately define message-history retention, offline delivery recovery, and idempotency-key retention.

Human read receipts remain separate from service checkpoints. To preserve the existing selective board-notification acknowledgment behavior, store explicit dismissals keyed by recipient and stable event ID, created only on a read action. The notification list derives eligible unread records from S2 and subtracts dismissals. A later prefix checkpoint can compact contiguous dismissals without marking intervening notifications read. Invitation notifications keep their control-data path.

Don't create an unread row when sending a message. A notification from an inaccessible audience remains filtered even if its source position falls within the recipient's unread range.

## Failure contract

| Failure | Required result |
|---|---|
| API exits before append | No committed message; retry with the same operation key. |
| S2 commits but the response is lost | Replay finds the original result; no duplicate append. |
| Two servers send the same key concurrently | One record; matching retries share its result; differing requests conflict. |
| Two writers update one brief revision | One revision succeeds; the other reports a conflict. |
| Replica or snapshot is lost | Rebuild before making freshness or key-absence claims. |
| Prepared reveal exists without a message | Recipient secret resolution fails for lack of committed-message proof. |
| API or Redis restarts | Service reconnects to S2 history from its journal checkpoint. |
| Service exits before dispatch | Resume its prepared batch. |
| Service exits after dispatch but before recording acceptance | Reconcile the stable batch marker in harness history; don't blindly dispatch again. |
| Machine stays offline | History accumulates in S2; its route remains reserved. |
| Membership or route is revoked | Close delivery and reject dispatch after revalidation; retain unresolved local evidence. |
| History is trimmed beyond a checkpoint | Pause with `cursor_expired`; require an explicit recovery decision. |
| Unknown schema or unsafe sequence value | Pause at that position; don't advance. |

## Migration and PR boundaries

Implement this in reviewable stages. Temporary compatibility behavior must be labeled; the target has no PostgreSQL append or recipient-event ledger.

| Stage | Change | Existing stack impact |
|---|---|---|
| 1. S2 source and replica foundation | Versioned source descriptors, cursor types, replay barriers, record adapters, and tests | Replace the new event tables in #120 with the source contract. |
| 2. S2 event gateway and routes | Direct chat replay/follow, versioned route boundaries, authorization, and backpressure | Rewrite #121 and transport parts of #122; retain route security. |
| 3. Service checkpoints and harnesses | Per-source journal migration and v2 event consumption | Adapt #122–#124; preserve registration, consent, daemon lifecycle, and uncertain-turn handling. |
| 4. Swarm state in S2 | Board reducers, conditional revisions, import, and derived notifications | Separate follow-up PRs for data migration and API cutover. |
| 5. S2 send idempotency | Conditional write protocol, complete operation index, and message-proof reveal resolution | Separate follow-up PRs replacing the pre-existing chat ledger. |
| 6. Snapshots and operating docs | Recovery acceleration, metrics, updated commands and skills | Update #125 around the final behavior. |

Stages 1–3 can consume existing chat messages without changing their writer. During that stage, the pre-existing send ledger remains, but no new PostgreSQL recipient event is written. Stage 1 also updates ordinary chat reads and streaming to decode both formats and account for internal records without presenting them as messages. Swarm automatic delivery moves to the S2 path only after stage 4. The implementation must expose this capability boundary instead of presenting the transitional system as complete.

For a stack whose PRs haven't merged and whose migrations haven't run, rewrite its new migrations and update dependent PRs. For any database where migrations have run, use forward migrations and an explicit cutover. Never rewrite applied migration history.

### Existing chat records and send keys

Retain chat streams and their sequence positions. Decode current chat records as a legacy version with a deterministic event reference. They already contain a derived client message ID, but they don't contain the original request digest required for conflict detection.

Before removing the ledger, import completed operation-key/digest/position mappings into a versioned bootstrap index stored in S2. Preserve `clientMessageKeySha256`, its actor scope, the legacy request-digest algorithm, and original record signatures. A retry checks the legacy key derivation as well as the new index; the original client key can't be recovered from its stored hash. Keep this bootstrap metadata internal to the server.

Use sized chunks and a final manifest with checksums for a large index. Treat the completed import as required migration data: new records can rebuild their index, but legacy raw-request digests can't be reconstructed from sanitized bodies. Preserve this baseline even if later optional snapshot hints are lost.

Gate writes for each chat during its final cutover. First deploy gate/version checks to every legacy writer and retry path, then drain in-flight work. Recover pending ledger entries by checking S2; finish already committed messages and deliberately resolve uncommitted attempts. Freeze legacy writers, import the final index, verify key counts and receipts, and switch the resource's writer version. Old server instances must reject writes to the new version. Never allow old ledger writers and new conditional writers to operate on the same chat concurrently.

### Existing swarm boards

Gate board mutations for a swarm. Export posts and replies with their IDs, audiences, authors, and original timestamps. Import them in a deterministic order that places parents before replies. Preserve the legacy feed ordering `(createdAt, id)` for imported records; use S2 order for subsequent writes and fix pagination around the cutover boundary.

Import the current brief as a baseline with its existing revision. Earlier brief versions are unavailable in the current schema and must not be fabricated. Import existing notification IDs, recipients, and read state into migration metadata. Legacy brief notices reference the available baseline and remain identified as legacy notices. They don't imply that an old brief revision was recovered. Compute post-cutover notifications from the canonical records' `notify` fields.

Use an import ID, conditional append positions, chunk checksums, and a final manifest so a restarted import can't duplicate content. Keep the source inaccessible until verification completes and the PostgreSQL resource points to it. Compare counts, IDs, audiences, bodies, parent relationships, and current brief state before switching reads and writes.

Retain legacy tables through the rollback window. Once new S2 writes are admitted, rollback means running compatible code against S2 or performing a gated reverse migration. Flipping a flag back to stale PostgreSQL rows would lose new content.

### Existing delivery routes and cursors

The unmerged v1 server migrations were replaced before deployment. The shipped CLI supports explicit overlap replay: `service migrate` requires a chosen S2 position and generation, stopped legacy workers, and delivery approval. It archives original journal bytes in SQLite, then stores a disabled v2 reservation until the remote boundary is verified. Pending v1 batches require explicit `--replay-pending` or prior resolution. Old binaries reject the v2 binding. The gated lossless procedure below is the rollout requirement if a deployment already ran v1 server migrations; it is not an automatic cursor conversion provided by the CLI.

A per-agent event cursor can't be converted numerically into an S2 source position. Require a migration boundary for every existing route and retain its pending journal until resolved.

For a lossless cutover with deployed v1 routes, briefly gate writes to the affected source, settle outstanding v1 send/event recovery, capture its v1 high-water mark and S2 tail, and let the old worker drain through that mark. An offline or uncertain worker leaves that source's route on v1 until it can finish or its owner explicitly chooses replay. Persist the v2 source boundary only after draining; then retire that route's v1 worker and release the write gate.

If a brief gate can't be maintained, keep the source on the legacy path or perform an explicitly approved overlap replay with stable event-ID deduplication. Don't choose “start from now” automatically. Store both protocol versions during migration and make old binaries refuse migrated route journals.

## Validation and rollout criteria

Automated tests must cover:

- Deterministic replay and snapshot equivalence, corrupt snapshots, complete key-index restoration, and exact cursor handling across filtered/internal records.
- Concurrent writers with identical and conflicting operation keys, brief revision races, and process failure before append, after append, and before HTTP acknowledgment.
- Grant preparation without append, lost append receipts, revocation during resolution, and rejection of a grant reference copied from another message or audience.
- Replay-to-follow continuity, bounded memory under a slow consumer, EOF backoff, JWT expiry, route revocation, and membership changes while idle and while a batch is queued.
- Codex uncertain-turn reconciliation, Claude owning-session acknowledgment, service restart, and wrong-machine or copied-credential rejection.
- Repeatable chat-key and board imports, legacy records, old-client rejection after cutover, and rollback after new S2 writes.
- Query instrumentation proving zero message/event/notification/ledger writes to PostgreSQL for ordinary sends in the target mode. Grant preparation, explicit read actions, and route configuration are counted separately.

Repeat the Portless test with the packaged CLI, actual S2-compatible streaming, two receiver identities, and automatic Codex turns. Check first delivery, an offline interval, restart, and no cross-delivery. Add a real Claude hook session and a test on two physical hosts before claiming those runtime paths have been manually verified. The earlier manual test used two logical machine configurations on one Mac and validated the previous PostgreSQL event implementation.

Measure append latency, conditional-append retry rate, replica lag, cold replay time, snapshot size, upstream reader count, bytes scanned per delivered event, gateway queue size, offline backlog, and batch completion latency. Compare PostgreSQL writes per message and S2 read amplification with the current stack; don't assume a performance improvement without measurement.

Release gates are no missing committed events, no silent checkpoint jumps, preserved access rules, retry tests passing under concurrency, and an operator-visible recovery state for every uncertain outcome. Storage class, shared-reader thresholds, and large-snapshot storage are tuning decisions based on those measurements. They don't change the protocol guarantees above.
