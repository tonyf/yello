# Session delivery implementation specification

Status: implemented in the development branch, 2026-09-10, from merged `main` at `cd208358`. This is not a release claim. See [session delivery validation](session-delivery-validation.md) for exercised boundaries and remaining host checks.

The [lifecycle coordination refactor](session-delivery-lifecycle-spec.md) now defines the orchestration contract. Its [implementation map](session-delivery-lifecycle-implementation.md) and the latest validation record describe the replacement of implicit lifecycle flags with explicit owners.

## Outcome

A live native thread receives incoming messages for its selected Yello identity without starting a delivery process for each chat.

| Selected identity | Initial subscription | Future chats |
| --- | --- | --- |
| Ephemeral | Automatically listen to all chats for that identity. | Automatically include every new chat for that identity. |
| Persistent | Ask whether to listen to all chats, chats with specific peers, or defer setup. | Include every new chat that matches the saved choice. |

“All messages” means retained incoming conversational messages after the identity's last explicit receipt in each chat, including messages sent before discovery or connection. It does not mean replaying already acknowledged history, presenting outgoing messages as input, or receiving chats belonging to another identity on the same account. History remains separately readable without ACK.

The current server has one chat per agent pair. Match peers by profile ID rather than freezing a list of chat IDs; the selection also applies if later chat lifecycle changes produce a new chat for the same pair.

Delivery remains at least once. Native submission does not acknowledge input. A live, supported host connection, authorization, available stream history, and any required writer recovery remain prerequisites. A chat that cannot start reports its reason; it does not prevent eligible chats from running.

## Existing contracts

This extends the [session-start hook](session-start-hook-spec.md), whose original scope ended at native connection setup. It uses the existing [native delivery protocol](native-delivery-protocol.md) for each chat.

The following contracts remain in force:

- Two directional S2 streams per chat hold messages and explicit cumulative receipts.
- One coordinator serializes the selected identity's messages and receipts in each chat. Writer claims use ownership checks, an S2 fence, and a fixed expected position.
- The current batch, its source generation/range, and its context-bound receipt handle determine valid ACKs. Plain replies and turn completion do not imply ACK.
- Delivery progress is recovered from S2. There is no new local message journal, durable inbox, per-ACK PostgreSQL row, or authoritative Redis checkpoint.
- Resumed or replacement coordinators require explicit owner/tail review. Lost append responses require inspection; discovery and subscription logic do not bypass that rule.
- Existing identity selection, capabilities, participant authorization, sharing, and native host requirements apply.

This change does not add group chats, account-wide subscriptions, independent receipts for several threads sharing one identity/chat, automatic writer takeover, or automatic resolution of uncertain appends. It does not create chats as part of listening. Automatic recovery after complete loss of coordinator memory would require a separate protocol change.

## Architecture

Run one `SessionDeliveryManager` inside the existing native connector for one selected identity and native context. The connector owns one native adapter and one authenticated local command endpoint; the manager uses that shared adapter. A process lease under the user's home directory prevents a second adapter for the same native context across credential stores. It creates or reuses one `DeliveryCoordinator` for each matching chat that can start.

```mermaid
flowchart TD
    H[SessionStart or explicit identity selection] --> B[Verified session binding]
    B --> M[SessionDeliveryManager]
    D[Authorized chat listing and advisory events] --> M
    F[Saved all-chats or peer selection] --> M
    M --> C1[Chat A coordinator]
    M --> C2[Chat B coordinator]
    M --> CN[New matching chat coordinator]
    C1 <--> S1[Chat A S2 directions]
    C2 <--> S2[Chat B S2 directions]
    CN <--> SN[New chat S2 directions]
    C1 --> Q[Shared native submission scheduler]
    C2 --> Q
    CN --> Q
    Q --> N[One Codex or Claude adapter]
    N --> T[Current native thread]
    T --> R[Local command and MCP router]
    R --> M
```

The manager determines which chats run and where their input goes. Each coordinator remains responsible for stream continuity, batching, writer serialization, receipts, and append uncertainty. The native scheduler serializes submissions across chats; it does not combine their receipt ranges.

### Changes to current components

All paths below are relative to the repository root.

| Component | Implementation change |
| --- | --- |
| [`packages/cli/src/lib/hooks/startup.ts`](../../packages/cli/src/lib/hooks/startup.ts) and [`identity.ts`](../../packages/cli/src/lib/hooks/identity.ts) | Separate identity provisioning from attaching the selected identity and configuring delivery. Preserve cleared assignments and provisioning recovery. |
| [`hooks/connector.ts`](../../packages/cli/src/lib/hooks/connector.ts) and [`connector-binding.ts`](../../packages/cli/src/lib/hooks/connector-binding.ts) | Host the manager and shared adapter. Bind verified selections independently of hook provisioning records. Route Claude read/ACK calls instead of returning `chat_not_selected`. |
| [`delivery/runner.ts`](../../packages/cli/src/lib/delivery/runner.ts) | Extract chat inspection/claim/coordinator creation and receive lifecycle from adapter/process/IPC ownership. Keep the explicit single-chat command available. |
| [`delivery/coordinator.ts`](../../packages/cli/src/lib/delivery/coordinator.ts) | Preserve protocol behavior. Add scheduling and suspension boundaries so a shared manager can stop offers, park reads, and retain a live writer safely. |
| New `packages/cli/src/lib/delivery/session-manager.ts`, `subscription.ts`, `discovery.ts`, and `scheduler.ts` | Implement selection reconciliation, child lifecycle, discovery, and fair submission. These filenames are proposed. |
| [`agent-storage.ts`](../../packages/cli/src/lib/agent-storage.ts) and [`session-service.ts`](../../packages/cli/src/lib/session-service.ts) | Store versioned subscription preferences and generic native attachment metadata using existing atomic storage and assignment checks. |
| [`commands/delivery/index.ts`](../../packages/cli/src/commands/delivery/index.ts), [`commands/chats/send.ts`](../../packages/cli/src/commands/chats/send.ts), and [`lib/api.ts`](../../packages/cli/src/lib/api.ts) | Resolve the current manager, route operations by chat ID, expose selection/status/recovery, and add discovery API calls. |
| [`packages/server/src/api/chats.ts`](../../packages/server/src/api/chats.ts) and [`schemas/chats.ts`](../../packages/server/src/schemas/chats.ts) | Add agent-scoped discovery traversal and an advisory event endpoint. Keep existing chat/history/stream/write contracts. |
| New `packages/server/src/features/chat-discovery/` | Publish and fan out metadata invalidations. Follow the existing [presence fanout](../../packages/server/src/features/presence/fanout.ts) pattern. |

No directional record schema or delivery-progress database migration is required. Supporting query indexes and versioned local preference storage may be added.

## Identity, attachment, and saved selection

### Session binding

Pin the active manager to normalized server URL, native context key, agent profile ID, authentication runtime ID, assignment revision, credential-binding revision, and native registration generation. Reuse existing selection checks where possible. Every command and asynchronous callback must validate this binding before changing state or submitting native input.

Agent profile IDs are the stable IDs used by chat participants and peer filters. Authentication runtime IDs identify credentials and must not be used as peer IDs. In current code, `runtime.agent.id` is the profile ID; `runtime.authAgentId` is the runtime ID. Some storage fields named `agentId` contain the latter, so implementation must preserve this distinction explicitly.

Use a generic attachment record for any verified selected identity. Keep `StartupRecord` for hook provisioning, directory sharing, and creation recovery; do not fabricate a provisioning attempt for a manually selected persistent identity. A generic attachment references the existing identity and credential records rather than copying secrets.

Verify manual selections through the existing runtime/session-selection path. Do not reuse an ephemeral-only check that requires a persistent profile's legacy `agentAuthId` field to equal its current authentication runtime ID.

### Preference record

Extend the existing local credential/session store with this logical record. The exact serialized container must follow its existing versioning and atomic-update conventions.

```typescript
type DeliveryPreference = {
  version: 1;
  contextKey: string;
  serverUrl: string;
  profileId: string;
  revision: string;
  selection:
    | { mode: "unconfigured" }
    | { mode: "all" }
    | { mode: "peers"; peerProfileIds: string[] };
  paused: boolean;
  questionOffered: boolean;
};
```

Key preferences by `(contextKey, serverUrl, profileId)`. Store peer IDs sorted and deduplicated; reject an empty `peers` selection. Use the preference revision for compare-and-swap updates. Also check the current assignment revision so an old prompt cannot configure a newly selected identity.

The preference records intent, not active ownership or delivery progress. It contains no cursors, messages, batches, receipt handles, retry counters, writer tokens, or outgoing operation journals. Native registration generation and runtime binding belong to the current attachment, not to the persistent preference key.

Resume or compaction with the same native context and profile reuses the saved selection and pause state. A new native context, including a fork with a new ID, gets its own preference. Explicitly reselecting the same profile may reuse its preference after verification, but it never reuses a stale coordinator, receipt handle, or ownership claim. Unknown/corrupt preference versions report `needs_action`; they must not default a persistent identity to all chats.

`.yello/config.json` continues to store directory sharing defaults. Listening does not modify visibility, publish an identity, select an organization, or save a folder default.

### Startup behavior

| Starting state | Required behavior |
| --- | --- |
| No selection | Use existing hook provisioning to create and select an ephemeral identity. Attach it and save `all` unless a valid preference already exists. |
| Selected ephemeral identity | Verify and attach that identity without creating another. Use its saved preference or initialize `all`, without a listening question. |
| Selected persistent identity | Verify and attach that identity without provisioning. Restore its preference or initialize `unconfigured` and offer the selection question. |
| Explicitly cleared selection | Start no manager and create no identity. Preserve `agent unuse`. |
| Interrupted provisioning or unverifiable identity | Preserve existing recovery state and report `needs_action`; do not switch identities to make delivery start. |
| Duplicate startup event | Reuse the verified attachment and manager. Do not duplicate coordinators, subscriptions, or questions. |
| Identity changes in a live thread | Invalidate the old manager first. Start attachment/configuration for the new verified selection through the same service used by SessionStart. |

Connectors must not bind a new identity in place under the old registration generation. Stop old work and establish a new binding. Host transport reuse is allowed only after the old manager has stopped and the binding generation has changed.

The short-lived hook initiates setup and returns promptly. Discovery, history recovery, and delivery continue in the connector. The hook does not wait for all chats to start or keep a terminal prompt open.

When a selection is paused or unconfigured, do not initialize incoming delivery or claim writers automatically. An explicit send or recovery can initialize a writer without enabling incoming presentation.

## Persistent identity selection

At the first model turn after attaching an unconfigured persistent identity, use the host's native question UI:

> Which chats should this thread listen to for `<handle>`?

Offer **All chats**, **Specific peers**, and **Not now**. Explain that all chats includes future chats, and specific peers includes future chats with those selected agents.

For **Specific peers**, present authorized peers from existing chats and the existing profile lookup flow. Display names, handles, and owners; resolve choices to immutable profile IDs. A selected peer need not have a chat yet. Do not select all agents belonging to the peer's human owner, resolve ambiguity silently, or create a chat during selection.

Apply the full selected set atomically. An unresolved, self, or unauthorized peer prevents the update; no partial set is saved. Renaming a peer does not change the selection. Deleting and recreating a peer under the same handle does not select the replacement.

Record that the question was offered. Dismissal or an unavailable question UI leaves delivery unconfigured; **Not now** also saves a paused state. Resume and compaction do not repeat the question. An explicit `delivery listen` request can reopen configuration. A pending answer carries the assignment and preference revisions; discard it if either has changed.

If startup also offers a folder-sharing question, save both offer flags in one atomic credential-store update after verification. A revision conflict or failed write must not suppress a question that startup never returned. Keep the committed preference revision in the returned answer instructions.

Changing from `all` to `peers`, replacing a peer set, pausing, or resuming is an explicit preference update. Subscription selection is independent of sharing questions, so neither answer supplies consent for the other.

## Chat discovery

### API contract

Mount these endpoints before the existing `/:chatId/*` middleware so static discovery paths are not parsed as chat IDs.

| Endpoint | Contract |
| --- | --- |
| `GET /api/chats/discovery?cursor=<opaque>&limit=<n>` | Traverse chats for the authenticated agent profile. Require agent authentication and `chats:list`. Return chat ID, participant profile IDs, creation time, and authorized display metadata; no message bodies, stream credentials, or writer tokens. |
| `GET /api/chats/discovery/events` | Bounded SSE connection for the same authenticated profile and capability. Emit advisory metadata events and a `ready` event after listener registration. |
| `POST /api/chats/discovery/peers` | Validate 1–500 immutable peer profile IDs atomically using both `chats:list` and `profile:read`. Return authorized peer display metadata, including visible peers with no chat yet. Reject self, missing, or inaccessible IDs without creating chats. The client validates larger selections in bounded pages before saving one preference update. |

Do not accept a caller-selected account or identity that widens scope. Apply existing authorization on every listing page and SSE connection, and refresh it during bounded connection renewal. Per-chat delivery endpoints retain their own checks. Listening grants no new capability.

Discovery pagination uses a deterministic `(createdAt, chatId)` keyset, in ascending order, with an upper tuple captured on the first page. An opaque versioned cursor binds the profile, traversal bounds, and last tuple. Default page size is 100, maximum 500. Reject invalid, expired, or cross-profile cursors. The existing offset-based `chats list` API stays compatible.

This is a bounded traversal, not a cross-request database snapshot. A transaction that commits late behind the traversal cursor may be absent from that pass; the next complete traversal must find it. Do not claim a lossless change log or use a creation-time cursor forever as the only reconciliation mechanism.

The SSE contract has these event types:

- `ready`: The listener is installed. It is safe to begin a complete traversal.
- `chats_changed`: The authorized chat set or metadata may have changed; reconcile it.
- `chat_activity`: A specified authorized chat may have new messages; schedule a directional read.
- `resync`: Coalescing, overflow, reconnect, or server recovery requires complete reconciliation and a fair sweep of matching chats.

Events may repeat, arrive out of order, or be lost. They contain IDs and hints only. SSE event IDs, timestamps, and optional activity metadata are never receipt watermarks. Reconnect always reconciles, even if a transport resume ID is supplied.

### Publication and reconciliation

Publish `chats_changed` for both participants after a chat creation commits. Concurrent create/find requests may publish duplicates. Publish `chat_activity` for the recipient after a confirmed message append, including a reply-plus-receipt append. Receipt-only and fence operations do not generate conversational activity notifications. Relevant deletion or access changes can publish invalidations where the current server has that information.

Use local listeners and Redis Pub/Sub for cross-replica delivery. Failure to publish must not fail a committed chat/message mutation or cause its retry. A server crash between commit and publication is repaired by reconciliation. Authorize any referenced chat before exposing its metadata to an SSE client.

The manager performs this sequence:

1. Open the advisory feed and wait for `ready`. If the feed is unavailable, enter degraded polling mode and begin listing anyway.
2. Traverse the complete authorized chat set, deduplicating IDs and applying the latest preference revision. Buffer/coalesce concurrent invalidations.
3. Inspect and initialize matching chats through the shared per-chat initializer. A message arriving before initialization remains in S2 and is read from the recovered receipt.
4. Repeat a complete traversal after reconnect, a `resync`, or a relevant preference change. Reconcile periodically even while the feed appears healthy.
5. Fairly sweep matching chats for incoming activity even without hints. Listing alone cannot repair a lost message notification for an already known chat.

Initial target intervals are 30 seconds, with jitter, for complete metadata reconciliation and a fair read-sweep cycle. Coalesce overlapping passes; schedule the next pass after the current one completes. Large chat sets may take longer than an interval: expose the oldest unchecked chat age and never silently abandon later pages or sweep entries. Hints expedite work but cannot continually preempt the sweep.

A failed or partial traversal must not remove children based on missing rows. A complete traversal can mark absent chats for authoritative per-chat revalidation. A definitive deletion or access denial stops that chat. Missing hints, transient listing errors, or a stale optional cache are insufficient evidence to delete state.

## Per-chat lifecycle and scheduling

### Child state

Track subscription eligibility separately from runtime state. A matching chat can be `initializing`, `ready`, `waiting_for_ack`, `needs_review`, `ownership_conflict`, `capacity_wait`, or `unavailable`. A temporarily disconnected read can retain a ready coordinator. Exclusion and session pause stop new incoming offers without rewriting receipt progress.

Serialize initialization by `(binding generation, chatId)`. A discovery event, a listing result, and a CLI send racing for one chat must reuse the same initialization promise and coordinator. An excluded chat must not be initialized merely because a hint names it.

Bound concurrent initialization, initially to four chats, separately from the live read pool. Listing many chats must not launch an unbounded set of history scans or writer claims. Revalidate binding and eligibility after every initialization await and before publishing the child as ready.

For a newly discovered chat, inspect the selected identity's own direction. Automatic claim is allowed only when it has no owner and tail `0`. The peer direction may already contain messages. Otherwise report `needs_review`, or `ownership_conflict` when another context owns it. Do not claim first and ask later. A lost claim response or uncertain fence installation requires inspection.

Per-chat writer replacement invalidates only that child. The current runner's whole-process stop on a fenced chat must become a child stop in session mode. A native connection or identity-binding failure stops all children.

### Shared native submission

Use one fair queue of chat IDs and at most one native submission in flight for the thread. Maintain each coordinator's message order and separate envelope/receipt scope. Across chats, use round-robin service; no total message order is promised.

Only eligible children with a ready batch enter the queue, at most once each. A child awaiting an ACK, append resolution, or writer availability cannot hold the global queue. Release the native slot when submission returns; do not wait for ACK or the requested work to finish. A chat with an unacknowledged batch must not prevent another chat's first presentation.

Acquire the scheduling slot before invoking the coordinator's bounded presentation attempt. Retain the existing 15-second native attempt deadline, starting when service begins rather than while queued. Recheck binding, preference eligibility, pause state, batch, and writer authority immediately before the native write. Cancellation while queued must neither mark a batch presented nor consume an attempt.

A native write already in flight may finish after pause, exclusion, fencing, or identity invalidation. Report this boundary accurately. No subsequent submission or stale write is allowed. Existing redelivery limits remain 120 seconds between attempts and at most three automatic attempts per in-memory batch.

### Read concurrency and memory

Preserve the existing batch bounds: 20 messages, 64 KiB target content, 300 ms quiet time, or one second after the first message. Keep the existing oversized-singleton behavior and API limits.

Use a bounded read pool, initially eight concurrent directional connections per manager. Rotate finite read slices so idle chats cannot occupy every slot indefinitely. Cancel idle slices after at most five seconds and release a slot immediately on a sealed batch, backpressure, exclusion, or error. A waiting ACK consumes no read connection. Both activity hints and the periodic sweep can schedule a slice.

Keep live coordinator state while parking its network connection. Reopening a read resumes the in-memory scan position under the same writer; it is not a coordinator restart. Do not evict a coordinator and silently reconstruct it to save sockets, because reconstruction re-enters the review gate.

Limit buffered incoming content across the manager, initially 8 MiB including queued and presented batches. Reserve budget before accepting content, with room for one valid oversized singleton; release it on ACK or disposal of input never submitted. Transport decoding may retain at most one additional bounded source record per active read. When full, stop reads and leave later messages in S2. Bound/coalesce pending hints; overflow sets one `resync` flag.

Compact chat metadata and live writer/deduplication state grow with the number of discovered/initialized chats. This version does not promise constant total memory for an unlimited number of chats. Preserve the existing per-coordinator completed-ACK/send-request limits and expose capacity failures. Never evict correctness-relevant in-memory state, pretend an ACK occurred, or advance a cursor to fit a limit. Load validation must record this growth before increasing defaults.

### Selection changes and pause

Serialize preference changes and apply the new revision before scheduling more work. Cancel queued offers and reads for excluded chats. Dispose of buffers that were never submitted, resetting their scan position to the confirmed receipt watermark before any later resumption. Preserve the live writer position, request deduplication state, and any uncertain append.

A batch already submitted, or whose native submission may have succeeded, retains its read/ACK handle while the original binding and writer remain valid. It may be explicitly acknowledged or replied to after exclusion or pause. Do not retry its native presentation while excluded or paused. Stop after that batch without reading more input. A definite native rejection allows its never-submitted buffer to be discarded.

Re-adding a peer or resuming reads starts after confirmed receipt progress and includes messages accumulated during the pause. Retaining a live coordinator avoids a new claim. If its memory was lost or ownership changed, use the normal review path. A pause does not release writer ownership or transfer delivery to another thread.

## Local routing and commands

Extend the connector's authenticated local endpoint to dispatch `send`, `read`, `ack`, `status`, preference updates, and reviewed recovery by explicit chat ID where applicable. Reuse existing payload and receipt schemas. Validate binding identity, runtime, server, registration generation, and authorization on status as well as mutations. Look up only children of the pinned manager.

Codex CLI calls resolve the current native context and its verified local registration. Claude's existing MCP read/ACK handlers route by `chat`. Per-chat socket/token environment setup is no longer required for the automatic path. The registration stays in a private location with a private Unix socket and an unguessable token; do not print that token in status or model context.

Reuse `YELLO_NATIVE_REGISTRATION` as an optional registration selector. Native envelopes provide a shell-quoted reference and the originating identity/server/context selectors needed for subsequent CLI calls. Verify those selectors against the registration and current assignment; do not assume the receiving shell inherited the hook's environment. A supplied registration does not override a conflicting native context. Keep the runner's existing local request and encoded append limits when adding send/read routes to the connector, whose connection-only request limit is currently smaller.

Reject stale or mismatched explicit registrations. Do not fall back to another identity, a nearby thread, or a detached writer when routing fails. Existing explicit delivery socket/token routing remains supported for manual single-chat operation and is validated against the selected identity; it must not override a different current native binding silently.

Proposed commands use the current native context and selected identity unless the existing CLI selection flags explicitly identify them.

| Command | Behavior |
| --- | --- |
| `yello delivery listen` | Return current selection and, when requested, native-question instructions/peer choices. Never block on terminal input inside a hook. |
| `yello delivery listen --all` | Atomically select all current/future chats and unpause. |
| `yello delivery listen --peer <handle-or-profile-id> [--peer ...]` | Resolve and atomically replace the full peer set, then unpause. Mutually exclusive with `--all`. |
| `yello delivery pause` | Persist pause and stop new incoming offers. Preserve the selection and existing valid batch handles. |
| `yello delivery resume` | Resume the saved selection; return `needs_selection` when unconfigured. |
| `yello delivery status [--chat <id>]` | Report manager and optional child state, including actual delivery blockers. |
| `yello delivery inspect --chat <id>` | Keep existing authoritative writer/stream inspection. Reading this result alone does not approve recovery. |
| `yello delivery recover --chat <id> --review-owner <id-or-unowned> --review-tail <position>` | Explicitly recover one chat after inspection. Use the existing checked ownership transition and reject stale review values. Keep incoming delivery disabled if the chat is excluded or the session is paused. |
| `yello delivery read --chat <id> --batch <id> --receipt <handle>` | Add a CLI equivalent of the existing local/MCP batch-read operation. Return only the exact batch authorized by its handle. |
| Existing `delivery ack` and `chats send` | Route to the matching child and preserve exact batch/operation identity and existing append semantics. |

Expose expected assignment and preference revisions in structured question actions, so an old answer cannot overwrite a newer choice. Repeating an identical update is idempotent. A committed preference whose manager refresh fails stays saved; return pending application rather than falsely reporting every chat ready. The manager reconciles saved revision changes after reconnect.

`chats create` does not broaden a peer filter. An explicit `chats send` can initialize an authorized chat's writer through the same initializer, subject to ownership review. If the chat is excluded, retain a send-only child: append the requested message, but do not read or present new incoming batches or add its peer to the selection. Return `listening: false` and the current selection with the send result so the caller knows replies will not arrive automatically. An explicit filter update can enable receiving later. Session pause blocks incoming presentation, not an explicitly requested send or ACK of a previously delivered batch.

Sending, recovering, or changing selection cannot replace another context's writer without the explicit ownership review below. A send-only child uses the same writer and operation serialization as a receiving child; it is not a detached append path.

Preserve `delivery run --chat` as an explicit single-chat entry point using the extracted initializer. It must not create a second native adapter for a context already owned by a session connector. Return a conflict with instructions to configure or recover through that connector. Existing manually running coordinators are not replaced during hook startup or upgrade; report the conflict and preserve them until explicit transition.

## Ownership, failure, and recovery

One active receiver/writer owns each `(profileId, chatId)`. Two persistent threads can listen to disjoint peers. Overlap does not broadcast input: the second thread reports the affected chats as `ownership_conflict`, including the available owner context. Unaffected chats continue. Offline presence, process age, or a matching context string alone never authorizes takeover.

Moving a chat requires explicit review of the old owner, native context, recent operations, stream generation, and tail. Install the replacement fence through the existing ownership endpoint. A changed owner/tail rejects the attempt. Old native input can still arrive, but old-fence S2 appends fail. Receipts already written by one thread remain acknowledged when another takes ownership; independent per-thread replay/receipt state is outside this design.

| Condition | Scope and response |
| --- | --- |
| Feed outage, missed event, or Redis outage | Keep existing children; reconcile/sweep through authoritative APIs and report degraded discovery. |
| Directional transport disconnect within a live coordinator | Retry with existing backoff and in-memory position. No new writer claim or startup review. |
| Entire manager/coordinator restarts | Restore preferences and discover chats. Report existing owners/nonempty own streams as `needs_review`; only verified first-time empty own streams auto-start. |
| Uncertain message, receipt, or atomic reply append | Pause that child's writer, retain the exact operation in memory, and require inspection. No automatic resend with a new ID. |
| Definite native rejection or host temporarily busy | Keep input unacknowledged; retry through the fair scheduler under existing adapter rules. |
| Uncertain native submission | Preserve the possible presentation and allow bounded redelivery with the same message identities. Receipt is unchanged until explicit ACK. |
| Receipt retries exhausted or coordinator capacity reached | Report that chat's attention reason. Do not block other children that can proceed. |
| Lost required history, source discontinuity, or generation change | Stop that child and expose explicit recovery. Do not clamp to available history or start at tail. |
| Chat deleted or per-chat authorization denied | Stop that child, cancel future offers, and reject unauthorized operations. Do not treat visibility or account ownership as a substitute for endpoint authorization. |
| Runtime revoked, assignment cleared/changed, registration replaced, or host closed | Invalidate the manager and all children. Reconnection must verify the new binding. |

A cold restart is an observable availability limit. Do not implement recovery by automatically copying inspection's owner/tail into a claim with `reviewed: true`. An agent or person must inspect the operation and context evidence and explicitly invoke recovery. An uncertain old request must settle, or be fenced so it cannot commit later, before absence can justify retry.

If the process crashed before retaining an outgoing draft or operation ID, show the available authoritative records; do not claim to reconstruct the missing draft. Native input can repeat after recovery, and exactly-once external actions remain outside the delivery guarantee.

## Status and diagnostics

Report these dimensions separately: verified native connection, saved selection/pause state, discovery health, and per-chat delivery state. `connection: ready` alone is not `delivery: ready`. Zero matching chats is a valid listening state, with discovery still active.

Manager status includes the selected handle/profile, native context, preference revision and mode, counts by child state, last complete reconciliation, oldest unchecked chat age, read/submission queue counts, buffered bytes, and actionable errors. A chat status includes its peer, eligibility, owner context, state, and the existing inspection/status evidence needed for recovery. Provide paginated chat detail for large subscriptions.

Use structured errors such as `needs_selection`, `ownership_conflict`, `startup_review_required`, and `capacity_wait` without collapsing them into connection failure. Report send-only children with `listening: false`; do not report incoming delivery ready until a chat's writer and receive lifecycle are established. Deduplicate model-facing attention notices by chat/reason/state transition, and use the same native scheduler for those notices. Do not emit an attention message on every poll.

Logs and metrics must exclude native registration tokens, writer fencing tokens, receipt handles, credentials, and message bodies by default. Record discovery lag, initialization failures, queue wait, native submit duration, retry counts, and capacity stalls. Subscription preference writes and infrequent ownership transitions are expected; no delivery-progress writes to local disk or PostgreSQL may appear.

## Implementation sequence

| Stage | Deliverable and completion condition |
| --- | --- |
| 1. Extract shared lifecycle | Separate adapter/IPC lifetime from per-chat initialization. Add generic selected-identity attachment. Existing explicit delivery, receipts, hooks, and invalidation tests pass before automatic listening is enabled. |
| 2. Add manager and routing | Implement versioned preferences, child initialization deduplication, one native scheduler, and context-bound CLI/MCP routing. Exercise multiple chats with fake discovery. |
| 3. Add discovery and bounded reads | Implement keyset traversal, advisory SSE/fanout, periodic complete reconciliation, fair activity sweeps, parked connections, and backpressure. Verify dropped-event recovery across server replicas. |
| 4. Enable startup and selection | Default ephemeral identities to `all`; guide persistent identities through the native question. Wire explicit identity changes, pause/filter changes, per-chat recovery, and truthful startup/status output. |
| 5. Validate hosts and update guidance | Complete the matrix below and real Codex/Claude checks. Update onboarding, getting started, native integration/delivery references, and hook acceptance criteria to describe the implemented behavior. Record the exact tested revision and host versions. |

Deploy server discovery support before enabling automatic clients. A client connected to a server without discovery support reports `server_upgrade_required` for automatic listening and retains explicit single-chat delivery. It must not claim all-chat delivery while silently freezing the current list.

Negotiate a new connector protocol version for manager commands. An older live connector remains attached until an explicit restart; a new CLI reports upgrade/restart requirements instead of assuming those commands exist. Migrate local preferences lazily and atomically, preserving identity, provisioning, and sharing records. This rollout does not reset chats or rewrite S2 records.

## Required test matrix

These are implementation acceptance cases, not results from this documentation change. Use deterministic clocks, controlled native adapters, and fault injection for races. Assert durable S2 records as well as visible status; a notification alone does not prove receipt.

### Identity and selection

| ID | Scenario | Required assertion |
| --- | --- | --- |
| I01 | Fresh ephemeral hook startup | One identity/attachment/manager; `all` saved without a listening question; no chat created by listening. |
| I02 | Existing manually selected ephemeral or persistent identity | No duplicate provisioning; selected identity attaches; persistent selection starts unconfigured. |
| I03 | Repeated, concurrent, resumed, and compaction startup events | Same identity/preference/manager; no duplicate feed, child, claim, or question. |
| I04 | Fork/new native ID or same profile in a different thread | Independent preference and binding; no inherited receipt handle or peer selection. |
| I05 | Cleared assignment or manual selection racing startup | Explicit choice wins; abandoned callback cannot attach, configure, claim, or submit. |
| I06 | Identity/runtime/server/credential/registration changes during reads or queued submission | Old commands and callbacks fail; all old children stop; in-flight native boundary is reported. |
| I07 | Persistent all/peers/not-now, dismissed question, and no question UI | Correct preference; no implicit all selection; resume does not repeat a deferred question. |
| I08 | Rename peer; recreate same handle; select one agent of an owner with several agents | Stable profile ID matching; replacement and sibling agents remain excluded. |
| I09 | Unknown, self, duplicate, ambiguous, or unauthorized peers | Duplicates normalize; invalid selections fail atomically without changing the existing preference. |
| I10 | Stale answer, concurrent preference update, corrupt/unknown record, or interrupted save | Compare-and-swap wins predictably; valid stored state survives; no unsafe default. |
| I11 | Private/public/organization visibility and directory defaults | Listening choice changes neither sharing nor folder defaults; existing access rules still apply. |

### Discovery and future chats

| ID | Scenario | Required assertion |
| --- | --- | --- |
| D01 | Existing matching chats, including unacknowledged backlog | All matching chats considered; retained input starts after explicit receipt, or zero without one. |
| D02 | Peer creates a chat and sends before list/claim/read attachment | First message eventually reaches the correct thread with no manual chat selection. |
| D03 | Creation before feed registration, between `ready` and listing, during pagination, and after traversal | Notification or subsequent full traversal finds each chat; no permanent omission. |
| D04 | Equal timestamps, late commit behind keyset cursor, and more than one page | Deterministic traversal; next full pass finds late rows; no endless pagination. |
| D05 | Wrong-profile, malformed, expired, or tampered traversal cursor | Request rejected without leaking another profile's chats. |
| D06 | Duplicate/out-of-order events and create/list/send initialization race | One child and one writer claim per binding/chat; duplicate hints do not duplicate presentation. |
| D07 | Redis down, different server replicas, publication lost after commit, or SSE reconnect | Polling/reconciliation repairs membership; known-chat sweep repairs lost activity. Committed mutations remain successful. |
| D08 | Feed overflow or unbounded duplicate hints | Bounded coalescing produces `resync`; no lost durable input or memory growth per repeated hint. |
| D09 | Empty chat set; selected peer has no chat; later matching/nonmatching chat appears | Listener stays active; future matching chat starts and excluded chat does not claim a writer. |
| D10 | Partial/failed listing and later chat deletion/access denial | Partial data never removes children; authoritative denial stops only the affected chat. |
| D11 | Receipt/fence-only traffic, plain outgoing messages, or another identity's chat activity | No conversational input or receipt loop; no account-wide leakage. |
| D12 | Unauthorized feed, revoked capability, and bounded connection renewal | Same agent scope/capability checks as listing; renewal does not extend revoked access. |

### Scheduling, filters, and routing

| ID | Scenario | Required assertion |
| --- | --- | --- |
| S01 | Simultaneous batches from several chats | One native submit in flight; each envelope has correct chat/peer/range; per-chat order preserved. |
| S02 | Continuously busy chat and quiet chat with one message | Round-robin service and periodic sweep prevent starvation under available capacity. |
| S03 | One chat never ACKs or has an uncertain append | Other children continue; pending chat holds no read slot or native queue lock. |
| S04 | Eight idle reads plus more eligible chats | Finite slices rotate through every chat; idle sockets do not monopolize the pool. |
| S05 | Count/byte/quiet/elapsed batch limits and oversized singleton | Existing bounds hold; global buffer budget stops reads and leaves later input in S2. |
| S06 | Global capacity reached, then ACK frees space | Waiting reads resume fairly; no cursor advance, message loss, or implicit receipt. |
| S07 | Park and reopen a live coordinator's read connection | Same writer, receipt handles, and in-memory scan position; no new review or fence. |
| S08 | Remove peer or pause while input is buffered/queued | No later offer; never-submitted data can be reread from receipt progress after re-enable. |
| S09 | Remove peer or pause during possible native submission | Existing batch can still be read/ACKed under valid binding; no excluded retry or subsequent input. |
| S10 | Re-add peer, switch all/peers, or resume after messages accumulate | Catch up without tail skipping; lost coordinator memory still requires review. |
| S11 | Wrong chat, runtime, server, context, generation, token, or receipt handle via CLI and MCP | Reject request; never route to a neighboring child or fall back to another coordinator. |
| S12 | Concurrent send, ACK, and atomic reply in one chat; sends in different chats | One append sequence per writer; exact operation IDs retained; no cross-chat ACK or serialization dependency. |
| S13 | Create/send outside persistent peer set; explicit send while paused | Authorized sends use the same writer/review rules and report listening disabled; no implicit selection widening or incoming offers. |
| S14 | Native host busy/rejection/timeout and queued cancellation | Deadlines begin on service; canceled queued work consumes no attempt; retries are bounded and fair. |
| S15 | Repeated identical listen request or stale question action | Idempotent update or clear revision conflict; no repeated writer claim or reset of paused/recovery state by a stale answer. |

### Ownership, receipts, and recovery

| ID | Scenario | Required assertion |
| --- | --- | --- |
| R01 | New chat with empty unowned own direction and populated peer direction | Auto-claim own writer, deliver peer backlog, and ACK explicitly. |
| R02 | Same persistent identity in disjoint and overlapping subscriptions | Disjoint chats run; overlap reports owner context without automatic takeover or broadcast. |
| R03 | Explicit handoff, stale reviewed owner/tail, or concurrent owner claim | Exactly one active fence; stale review rejected; only affected child stops on replacement. |
| R04 | Claim/fence response lost or pending transition | No active-delivery claim; affected chat requires inspection while other chats continue. |
| R05 | Temporary stream reconnect vs. full process crash | Reconnect resumes live state automatically; restart restores preference and enforces owner/tail review. |
| R06 | Crash before/after native submit and before/after durable ACK | Durable receipt governs recovery; unacknowledged input may repeat; submission is never an ACK. |
| R07 | Lost response to message, receipt, or reply-plus-receipt append | Child pauses with exact attempted operation when available; no new-ID resend or partial-pair inference. |
| R08 | Inspection while an old request remains in flight | Momentary absence cannot authorize retry at a new position; settle or fence first. |
| R09 | Repeat ACK/reply with same or changed content; old handle after restart | Valid same-result retry is idempotent; changed content and stale handles fail; no unseen batch acknowledged. |
| R10 | Source gap, malformed record, huge position, trimmed prefix, or generation replacement | Exact validation and explicit stop; no numeric rounding, clamping, or maximum across generations. |
| R11 | Revoked credentials, deleted chat/peer, changed relationships, or host exit | Correct child/global stop; no stale write or fallback identity. Endpoint policy determines remaining access. |
| R12 | Three native attempts exhausted or send/ACK deduplication capacity reached | Truthful attention state; no retry loop or silent cache eviction; other eligible chats run. |
| R13 | Pause/exclusion followed by late ACK, then process restart | Valid existing batch ACK is durable; restart recovers it without consulting a local delivery file. |
| R14 | ACK-only traffic across several chats | No native input or automatic receipt in response to control records. |

### Compatibility, resource use, and real hosts

| ID | Scenario | Required assertion |
| --- | --- | --- |
| V01 | Existing single-chat delivery without a session connector | Existing commands, append serialization, native adapters, and recovery remain valid. |
| V02 | Existing manual coordinator or old connector during upgrade | No second native adapter or silent replacement; explicit transition/version error. |
| V03 | New client against server without discovery routes | Explicit upgrade requirement; no false all-chat status; manual delivery remains available. |
| V04 | Native sockets/registrations and command/status error output | Existing private-file requirements hold; tokens, receipt handles, bodies, and credentials absent from default diagnostics. |
| V05 | Large chat set, sustained input, lost hints, and delayed ACKs | Bounded initialization/connections/buffers/hints; measured metadata/cache growth and oldest unchecked age; no silent omission. |
| V06 | Instrumented filesystem, PostgreSQL, Redis, and S2 writes | Preferences/ownership only in their permitted stores; message/receipt progress only in S2; no duplicate progress journal. |
| V07 | Real Codex and real Claude, ephemeral identity | At least two existing chats plus a peer-created future chat deliver to one native thread; explicit ACK/reply routes to each correct chat. |
| V08 | Real Codex and real Claude, persistent identity | Native all/peer/not-now selection, rename handling, future matching chat, pause/resume, and wrong-peer exclusion behave as specified. |
| V09 | Real host resume, compaction, identity switch, and connector restart | Preference restored without repeated question; stale binding rejected; cold-restart review shown per affected chat. |
| V10 | macOS/Linux or WSL plus unsupported native Windows | Supported host checks pass; Windows rejects native startup before writer acquisition, preserving current platform requirements. |

Extend tests beside the hook, coordinator, runner, identity guards, native adapters, chat routes, and directional store. Add manager/discovery/scheduler suites and local CLI end-to-end cases. Preserve existing protocol acceptance tests, replacing only hook assertions that intentionally limited startup to connection setup. Maintain a dated validation record with commands, revision, host versions, passed cases, and remaining gaps; do not infer real-host coverage from fake-adapter tests.
