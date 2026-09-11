# Session delivery lifecycle coordination specification

Status: implemented in the development branch at `861bb5f1`, 2026-09-10. See [validation](session-delivery-validation.md) for exercised boundaries, an intermittent test failure, and remaining host limits. Refactor baseline: [PR #165 at `447922eb`](https://github.com/tonyf/yello/commit/447922eb4961ac2ff2605f445539f76081d55511).

This specification refines the lifecycle, scheduling, recovery, and validation requirements in the [session delivery specification](session-delivery-spec.md). The [native delivery protocol](native-delivery-protocol.md) remains authoritative for writer claims, directional records, receipts, and append uncertainty. This specification takes precedence for orchestration behavior where the earlier implementation description differs.

Implementation companion: [TypeScript interfaces and representative control flow](session-delivery-lifecycle-implementation.md) records the implemented file map and the design examples for state/event/effect unions, the controller boundary, binding replacement, recovery, command admission, and capacity interfaces.

Implemented follow-up: the [discovery and scheduling specification](session-delivery-discovery-scheduling-spec.md) refines metadata admission, initial inspection retries, reserved control capacity, and deletion invalidation. Its September 11 implementation supersedes the original T14 metadata-publication rule and partitions the four control slots as described below.

## Outcome and scope

Every session and chat transition has one owner. Command admission, background scheduling, resource cleanup, and status derive from the same state. Asynchronous completions cannot reactivate an obsolete binding, bypass a recovery gate, or recreate a removed child.

The refactor preserves one native adapter per native context, one session manager for its verified selection, and one live coordinator per chat within that manager. Coordinators retain ownership of stream continuity, batches, writer serialization, operation deduplication, and receipt validation.

No new durable inbox, message journal, receipt store, automatic writer takeover, or exactly-once action guarantee is introduced. S2 remains authoritative for delivery progress. Identity selection, persistent listening consent, capability checks, explicit review before writer replacement, and the manual single-chat delivery command retain their contracts. Host version support and server schemas do not change as part of this refactor.

The scope includes the four concerns raised in [review 5173073102](https://github.com/tonyf/yello/pull/165#pullrequestreview-5173073102): capacity waiting, chat removal, legacy binding replacement, and malformed attachment handling. It also covers the earlier binding, retry, and recovery races. The review's asserted 100 ms read frequency is not a specification premise: actual read frequency depends on sweeps and hints. The required property is no repeated capacity-blocked read without a capacity grant.

## Required invariants

| ID | Invariant |
| --- | --- |
| L01 | Only an active, verified session can admit delivery work. The published command router and presenter belong to the same binding and manager instance. |
| L02 | Before native message input is written, the corresponding read/ACK route exists and recognizes its receipt. Native submission alone never advances the receipt watermark. |
| L03 | At most one coordinator owns a chat within a manager. Repeated discovery, bind, send, and retry requests coalesce only when their complete operation identity matches. |
| L04 | Closing admission precedes draining or invalidating resources. An admitted operation is accounted for before its first asynchronous step. |
| L05 | Stale completions cannot publish active state, clear a newer failure, submit input, or schedule another write. A stale network result may still describe a real external effect and must be handled as such. |
| L06 | Pause, exclusion, capacity waiting, and transient read failure do not replace a writer or discard a valid presented receipt. |
| L07 | Recovery validation failure before claim dispatch preserves a still-valid original coordinator. After replacement claim dispatch, the original coordinator is never automatically restored. |
| L08 | A capacity-blocked child performs no new directional read until capacity is granted. Discovery hints and sweeps do not override that restriction. |
| L09 | Confirmed chat deletion or access loss retires that child. It does not create an impossible writer-recovery notice or stop unrelated chats. |
| L10 | A legacy connection-only binding has no active or pending delivery manager. A terminal session failure disables all child admission before another native queue item can run. |
| L11 | Status and notices are projections of authoritative lifecycle state; they do not establish a second source of lifecycle truth. |
| L12 | Mutable storage and transport inputs are parsed within an error boundary. A timer, request callback, or promise completion cannot terminate the process through an unhandled exception. |

L02 is a guarantee at admission and native-write time. Revocation, host loss, deletion, or an explicit binding replacement can subsequently invalidate a receipt. The system must report that boundary; it cannot guarantee successful ACK after authority is lost.

## Ownership and module boundaries

The names below are proposed implementation boundaries, not a requirement to introduce a framework. Use local TypeScript discriminated unions, synchronous transition functions, and explicit effects.

| Owner | Owns | Does not own |
| --- | --- | --- |
| Session lifecycle controller | Binding verification, native readiness, manager/router publication, legacy transitions, invalidation, manager drain, and session failure | Chat writer positions, receipts, or preference persistence |
| Chat lifecycle controller | One child's initialization, operation admission, recovery phases, retirement, retry scheduling, and coordinator resource handle | Duplicated batch contents, writer tokens, or independent receipt state |
| Session scheduler | Initialization/read/native slots, FIFO queues, deadlines, capacity ledger, and capacity grants | Identity decisions, writer takeover, or error classification |
| Delivery coordinator | Serialized send/ACK operations, writer proof, scan position, batches, receipt handles, deduplication, and uncertain operations | Whether another chat can run or whether the session is legacy/active |
| Binding/storage boundary | Parsed attachment snapshots, assignment/preference compare-and-swap, registration ownership checks | Starting or stopping managers as an incidental effect of reading storage |
| Transport and API adapters | Bounded I/O and classified results with evidence about whether a write may have happened | Publishing lifecycle state or independently choosing retries |

The existing connector and session manager become effect runners and routing facades for these owners. Remove redundant flags and catch blocks as their responsibilities move. Extracting the existing mutable fields into more files without consolidating transitions does not satisfy this specification.

## State model

### Session state

Use a tagged state whose payload encodes resource ownership. An active manager cannot coexist with a legacy or failed tag. A draining state may retain private cleanup handles, but those handles are unavailable to new command or scheduling admission.

| State | Owned resources and admitted work |
| --- | --- |
| `unbound` | Native transport/registration may exist. Only connection status and a new bind are allowed. |
| `attaching` | One attempt verifies binding and native readiness and constructs the manager. Delivery commands report `delivery_initializing`; no writer claim or presentation starts. |
| `active` | One verified binding, manager, and command router are published together. Per-chat admission rules apply. |
| `draining` | New delivery admission is closed. Old resources and admitted-operation results are retained for cleanup. A replacement request may be pending. |
| `legacy` | Verified connection-only binding; no manager initialization or delivery task survives. Delivery commands report `native_connector_upgrade_required`. |
| `failed` | No delivery admission. A structured cause records whether explicit rebind can retry. Owned transport may remain available for connection status and rebind. |
| `closed` | No admission, timer, listener, lease, or owned transport remains. Terminal for this connector instance. |

Connection readiness and saved listening preference remain separate status dimensions. Zero eligible chats and a paused selection are valid `active` states. Discovery degradation does not by itself fail the session.

### Chat state

A child instance has a unique identity even when its chat ID matches an earlier instance. Its phase describes resource ownership; receiving eligibility and coordinator observations are separate, typed dimensions.

| Phase | Contract |
| --- | --- |
| `dormant` | Discovered or explicitly requested, with no coordinator or claim in progress. An excluded chat remains dormant unless an explicit send requires it. |
| `initializing` | Exactly one inspection/claim attempt. It can publish only into this instance under the current session binding. |
| `live` | A coordinator exists. Its read/presentation blockers and write authority determine allowed operations. |
| `recovering` | New send/ACK admission and incoming work are closed. The prior coordinator, if present, is retained during drain and validation; replacement has named phases below. |
| `review` | An explicit review is required. The payload distinguishes no coordinator, retained coordinator with valid input, fenced authority, and uncertain mutation. It cannot treat these as interchangeable failures. |
| `retiring` | Admission and normal status visibility are closed. Only already-admitted effects and cleanup remain. |
| Removed | No active child entry. This is the result of retirement, not a permanent error row in normal chat status. |

Receiving eligibility is derived from the current selection and pause state. The scheduler separately tracks typed reasons such as `waiting_for_ack`, `capacity_wait`, `retry_wait`, and a busy operation. Capacity waiting blocks reads; it does not block presentation of input already buffered by that child. Writer uncertainty blocks mutations, regardless of whether incoming delivery is selected.

The coordinator exposes a read-only snapshot of protocol state and explicit mutation methods. Reading a status or eligibility property must not seal a batch, advance a timer, or change state. Batch quiet/elapsed deadlines become explicit scheduler events.

### Binding and operation identity

Each live session pins normalized server URL, native context, profile ID, authentication runtime ID, assignment revision, credential-binding revision, and registration generation. Use a separate monotonic in-memory session epoch to identify each resource lifetime. A child instance ID and an operation ID distinguish replacements and retries within that epoch.

Every asynchronous effect carries `(sessionEpoch, childInstanceId?, operationId)`. Preference-sensitive effects also record their admission revision and recheck the current preference immediately before native input. A later preference revision does not invalidate an already presented receipt by itself.

Only the owner may commit an effect's completion. A matching chat ID or registration generation alone is insufficient. A failed attempt may retry within the same generation, while a pending duplicate must share its existing attempt.

## Transition execution and command admission

All external events enter the appropriate owner: bind requests, parsed storage changes, host readiness/loss, complete discovery snapshots, activity hints, preference changes, commands, timer deadlines, and effect completions.

A transition synchronously checks its guards, changes state, registers admitted operations, and produces effect descriptors. Network calls and resource drains run outside that transition. Their completions re-enter with operation identity. No global transition queue or lock may be held while awaiting a child write, native response, discovery traversal, or resource close.

Queue keys include the resource instance and operation class. An old read keyed only by chat ID must not suppress a replacement child's work. Cancellation distinguishes queued work, which has not executed, from dispatched work, whose external effect may be uncertain. Canceling a queued promise must not masquerade as successful initialization or a completed write.

| Operation | Admission and revalidation |
| --- | --- |
| `status` | Authenticate the requested scope; return a consistent projection. It never repairs binding, starts a writer, or consumes a question. Connection status can report an attaching/failed session without admitting delivery. |
| Explicit `send` | Require an active session and accessible child. Selection does not have to include the peer. Reserve admission before initialization; recheck the child instance and gate after each awaited prerequisite and before entering its writer queue. |
| Batch `read` | Require the original valid binding, permitted chat access, and a retained receipt handle. Pause/exclusion alone do not reject it. During recovery validation it may read retained input; after replacement dispatch the old handle is unavailable. |
| Batch `ack` or reply-plus-ACK | Validate receipt and writer state; synchronously register admission before entering the coordinator queue. Recovery/retirement gates reject new requests. Pause/exclusion alone do not reject a valid late ACK. Uncertain or fenced writer state retains existing protocol restrictions. |
| Automatic read | Require a live eligible child, read eligibility, a read slot, and any required capacity grant. Activity and snapshots cannot bypass blockers. |
| Native presentation | Require an active session, eligible child, current batch, retry eligibility, native slot, and working receipt routing. Revalidate immediately before the adapter writes input. |
| `recover` | Require explicit reviewed owner/tail and active session authority. Close the child gate before awaiting any initialization or operation drain. |

Admitted send/ACK operations must remain observable until their outcomes settle. A recovery gate prevents later admission but does not abort an already-dispatched append merely to accelerate recovery. Identity revocation and access loss can require immediate invalidation; neither cancellation nor an aborted client request proves an append was absent.

## Session transitions

| Event | Required transition and effects |
| --- | --- |
| New compatible bind | Enter `attaching`. Verify the complete binding and native readiness, construct the manager without starting background work, then publish router and manager in one transition to `active`. |
| Duplicate pending or active bind | Coalesce only if binding, mode, and attempt match. Do not start another manager or rotate authority. |
| Explicit retry after failed initialization | Drain prior owned resources and begin a new attempt. A matching generation must not suppress this retry. Terminal unsupported configuration remains a controlled failure until corrected. |
| Identity or registration authority changes | Close admission and advance the session epoch before draining old resources. Rotate only an owned registration when required. A new manager starts only after verification and completion of conflicting resource cleanup. |
| Binding rotates during a bind request | Preserve authentication against current authority. The selecting caller may reread and verify the same endpoint/context/server and retry once with the new generation. Recheck assignment before saving or retrying. No unbounded repair loop. |
| Legacy bind replaces an active or attaching manager | Enter `draining`, invalidate pending initialization, cancel queued input, and stop/drain manager resources. Enter `legacy` only after cleanup. Do not accept legacy mode by changing a flag while a manager remains alive. |
| Modern bind replaces legacy mode | Verify and create a new manager through `attaching`; old legacy state cannot bypass initialization. |
| Native busy/transient readiness failure | Retain the active resource lifetime with a bounded retry deadline; do not interpret it as revocation or new writer ownership. |
| Terminal adapter failure, identity revocation, or cleared assignment | Close all child admission synchronously, then drain/stop through one session transition. No next native queue item may run. Report the classified failure. |
| Malformed/unsupported attachment | Treat the parsed observation as invalid binding. Close admission and dispose of manager resources, then report a controlled failure. Replacement detection must not reparse the same failing record outside an error boundary. Do not repeatedly rotate authority on each timer tick. |
| Registration belongs to a replacement connector | Close this connector. Never overwrite or remove another generation's registration. Unreadable ownership evidence cannot authorize replacement of that file. |
| Host close or process shutdown | Enter `draining`, cancel queued work, settle bounded cleanup, release owned resources, then enter `closed`. Cleanup is idempotent. |

Binding observation should produce one typed result: current, changed, replaced, or invalid. Classification may inspect both saved assignment and attachment, but each read/parse failure is contained. Timer and request paths consume this same result. Failure reporting and shutdown callbacks also need a final error boundary.

The receipt router must be installed before an adapter can emit a message; this includes a host that calls ACK immediately during submission. Adapter submission completes on the bounded native input result; it must not await the model's read, ACK, or turn completion. An immediate ACK can enter the coordinator queue without creating a dependency in which submission waits for that same ACK. Generated shell commands continue to select the exact context, server, credential store, and registration, and clear inherited manual socket/token overrides. Both CLI output modes must expose a persistent identity's offered delivery question and revisions.

## Chat transitions and recovery

### Initialization and suspension

Automatic initialization inspects first. It claims only an unowned own direction at tail `0`; any other state requires the existing explicit review. An explicit send may initialize an excluded chat without changing listening selection. A successful claim remains represented if preference changes while the claim is in flight; the resulting coordinator becomes send-only or paused as appropriate.

Pause/exclusion cancel queued reads and offers, abort active read slices, and dispose only of input definitely never submitted. Preserve the writer, outgoing request IDs, uncertain operations, and presented or possibly presented receipts. Resume reuses that coordinator and reads from its retained position. It does not claim again.

A failed read or presentation updates only its own operation's failure record. A successful older read cannot clear a newer presentation failure. Retryable read-only errors, definite pre-write failures, terminal authority failures, and uncertain mutations have different transition results. Error code alone is insufficient when the same timeout can occur before a check or after dispatching a claim.

### Recovery phases

| Phase | Required behavior |
| --- | --- |
| `gating` | Reject new send/ACK requests with `recovery_in_progress`; stop automatic reads and offers. Retain original coordinator state. |
| `draining` | Await admitted initialization, writes, and presentation attempts. Track these admissions explicitly; capturing a queue tail is sufficient only after all ways to extend it are closed. Cancel and release read slices. |
| `validating` | Inspect fresh authoritative state after the drain. Validate the caller's exact owner/tail, binding, and chat access. Do not replace the caller's review with values from this inspection. |
| `claiming` | Immediately before dispatch, invalidate the old coordinator's command route and publish the replacement attempt. Use the validated inspection and the existing expected-owner/position checks. |
| `installing` | A successful claim may publish one new coordinator only if its attempt and binding are still current. Release the recovery gate and derive eligibility from the latest preference. |
| Pre-claim failure | If original authority remains valid and admitted operations settled, retain the old coordinator and release the gate. A stale review or transient inspection error must leave its valid batch read/ACK usable. |
| Post-dispatch failure | Never automatically restore the original coordinator or retry the claim. Preserve the existing explicit inspection requirement for uncertain fence installation. |

A drain timeout does not permit claiming while an old append may still commit. Keep the child gated and report the pending/uncertain operation. If it later settles, a new explicit recovery can proceed. Revocation or confirmed deletion overrides recovery and retires the affected resources. Other chats remain schedulable throughout.

### Removal after authoritative revalidation

A complete snapshot that omits a chat schedules revalidation; a partial or failed traversal cannot remove it. A typed chat-level not-found or access-denied response confirms retirement. A network error, server upgrade error, malformed response, or generic server failure does not establish deletion. Identity-wide authorization failure is a session failure, not a series of child removals.

Retirement closes admission, invalidates the child instance, cancels its queued reads/presentations/notices, aborts read slices, releases capacity grants, and removes it from normal status. Do not offer `delivery recover` for an inaccessible or deleted chat. An already-written native input may still exist; later commands must fail deterministically through access/receipt validation.

Keep only the private handles needed to finish cleanup of admitted operations. Release buffered content after it is no longer needed by those operations. Retirement must not advance a receipt watermark or claim that a dispatched append was canceled on the server.

An older snapshot, hint, read, inspection, or initialization completion cannot resurrect that instance. A traversal begun after confirmed removal may publish a new dormant metadata instance for the same ID. Fresh authoritative access validation must precede its coordinator installation, claim, or delivery. Bounded negative caches may suppress repeated absent IDs, but correctness cannot depend on retaining tombstones forever. A newly created chat for the same peer has a new chat ID and follows normal initialization and saved peer selection.

## Scheduler and capacity contract

Keep four total control slots, partitioned into one foreground, one membership, and two background slots by the discovery specification. Other defaults remain eight read slices of at most five seconds, one native submission, an 8 MiB incoming content budget, and bounded/coalesced discovery hints. Preserve batch bounds and the existing 15-second native attempt deadline, 120-second presentation interval, and three automatic attempts per in-memory batch.

The scheduler accepts typed work requests and derives admission from lifecycle state. It does not decide lifecycle transitions by polling mutable coordinator fields. Eligible chats receive FIFO service with at most one queued item per instance and work class. A delayed ACK never holds a read/native slot or another chat's operation gate.

### Capacity waiting

Content accounting includes pending, queued, and presented batches. Reserve bytes synchronously before accepting a record. A rejected record leaves its scan position and receipt watermark unchanged, ends that read slice, and records `capacity_wait` with the required byte count and source position. The payload stays in S2; do not retain an unbounded second buffer of rejected records.

While blocked, hints and periodic sweeps may update metadata but must issue zero additional directional reads for that child. Waking merely because a loop iteration or timer elapsed is forbidden.

ACK or disposal releases bytes and produces a capacity event. The scheduler fairly grants available capacity to waiting children whose next record can fit. Account for grants as reserved capacity before reopening streams, so several waiters cannot all spend the same released bytes. Release unused grants on cancellation, retirement, source error, or a changed instance. Preserve one valid oversized-singleton allowance when no other content/grant occupies the budget; transport decoding remains bounded by at most one API-limited record per active read.

Capacity waiting applies to reading more input, not to sealing or presenting that child's existing buffer. Quiet/elapsed batch deadlines must still fire, allowing existing content to be acknowledged and freeing capacity. An older waiter that cannot yet fit has priority over younger grants: reserve subsequent released capacity for it until its record can run. Existing buffered input must remain presentable and acknowledgeable while those reservations accumulate. Starvation tests must include a large waiting record competing with smaller records; a fit-only policy must not postpone it indefinitely when ACKs continue to release space.

### Retry and timer ownership

Use an injectable monotonic clock and explicit next deadlines for reads, native readiness, presentations, discovery reconciliation, and notices. A timer wakes due work; a sweep or hint cannot reset a backoff or capacity wait.

Read-only transient failures use the existing bounded retry policy. A definite pre-write presentation failure preserves the same batch/handle and does not consume a native presentation attempt; retry eligibility is separate from the interval after a submission that may have occurred. A dispatched claim or uncertain append always enters the protocol's review path. Retries never create a replacement operation ID to disguise an uncertain mutation.

The initial timer policy is explicit and testable; implementation must not choose a shorter delay merely because a queue becomes empty.

| Waiting condition | Earliest automatic wake |
| --- | --- |
| Capacity denied | A capacity grant; elapsed time alone never qualifies. |
| Transient child read/check failure or definite pre-write presentation failure | Five seconds after failure, or a later validated server retry deadline when supplied. No attempt is consumed for input definitely not written. |
| Native connection still initializing or temporarily not ready | At most one readiness probe per second, after connector setup permits that probe. No child claim while initial setup is incomplete. |
| Input submitted or possibly submitted, with no ACK | Existing 120-second interval and three-attempt limit for that same in-memory batch. |
| Complete discovery reconciliation | Existing 30-second interval with its current jitter, or a coalesced resync event; a failed traversal retains its existing backoff. |
| Uncertain claim/append, or terminal authority failure | No timer-driven replacement or mutation retry; explicit recovery or a verified new binding is required. |

## Status, errors, and notices

Preserve existing CLI/MCP commands and required response fields. Expose additive lifecycle phase, blocker, retry deadline, and capacity-wait information as needed. Internal phase names need not replace existing public error codes. Status must distinguish connection readiness, listening preference, discovery health, and each child's actual ability to proceed.

Only actionable current states produce native notices. Ownership/history/uncertainty review may warrant a notice. Normal capacity waits, pauses, exclusions, and confirmed removal do not. Notice keys include session epoch, child instance, and reason revision; revalidate immediately before native write. A legacy or failed session cannot emit a delivery notice through a manager whose command route is unavailable.

Diagnostics record transition reason, scope, operation class, queue/slot counts, bytes/grants, retry deadlines, and stale-completion counts. Exclude message bodies, credentials, registration tokens, writer fencing tokens, and receipt handles. Tests assert these diagnostic restrictions.

## Implementation boundaries and migration

| Existing area | Required change |
| --- | --- |
| `hooks/connector.ts`, `connector-binding.ts`, `connector-delivery.ts` | Add one session lifecycle owner; replace independent legacy/failure/manager flags and reparsing refresh paths with typed observations and transitions. |
| `hooks/attachment-service.ts`, `host-connection.ts`, `registration.ts` | Preserve verified bounded rebinding; expose typed binding outcomes and retain all authority checks. |
| `delivery/session-manager.ts`, `session-child.ts` | Introduce the child phase model, operation admission tracking, recovery transaction, retirement, and consistent status projection. |
| `delivery/work-pool.ts` and proposed scheduler module | Distinguish queue cancellation from completion; use instance-scoped keys, explicit deadlines, capacity waiting/grants, and fair slot allocation. |
| `delivery/coordinator.ts`, `initialize.ts` | Expose pure protocol snapshots and explicit timing events; retain serialization, mutation uncertainty, and the claim boundary. Remove orchestration decisions duplicated in the coordinator. |
| `delivery/discovery.ts` | Deliver typed complete snapshots/hints/failures with attempt identity. Keep authoritative reconciliation and advisory-event semantics. |
| CLI/MCP routing and tests | Route through the shared admission boundary; preserve command, receipt, output, and compatibility contracts. |

Implementation proceeds in these dependency-ordered increments, each with its relevant acceptance tests:

1. Capture existing behavior and add failing regressions for the confirmed lifecycle gaps. Define states, events, effect results, clocks, and the independent test model.
2. Move session binding, readiness, legacy replacement, and failure handling under the session lifecycle owner. Retire the old session flags in this increment.
3. Move child admission, initialization, recovery, and removal under the chat lifecycle owner. Preserve explicit send and late-ACK behavior.
4. Consolidate scheduling, operation-specific retry deadlines, and capacity grants. Remove duplicate polling admission logic and mutating observation getters.
5. Run integrated lifecycle sequences and host checks, then update the implementation and validation references with exact tested revisions and remaining limits.

Maintain one authoritative implementation during each increment. Do not run old and new managers against the same native context as a migration experiment. No persisted message-state migration or S2 rewrite is needed. Existing attachment/preference formats and connector protocol version 2 remain compatible; any discovered need for a wire-format change requires an explicit amendment before implementation. A process restart still loses volatile coordinator memory and invokes the existing review contract.

## Acceptance and verification

### Deterministic lifecycle tests

Inject clocks, effect executors, and controlled completions. Test state/event sequences without real sleeps. The reference model describes permitted actions independently of the production transition functions; it must not call those functions to decide expected results.

Generate bounded event sequences with fixed seeds and explore targeted completion orders at every asynchronous boundary. After each step, assert L01–L12, resource ownership, admission decisions, and permitted effect counts. Preserve minimized failing sequences as named regressions. Include cancellations and stale successes as well as rejected promises. A total assertion count is not a completion criterion.

| ID | Sequence | Required evidence |
| --- | --- | --- |
| T01 | Duplicate bind while attaching; initialization fails; retry with same generation | One pending attempt, one cleanup, one replacement attempt; failure does not suppress retry. |
| T02 | Identity switches during verification, manager construction, read, and native preparation | No stale manager publication or native input; old runtime cleaned once; replacement router and presenter match. |
| T03 | Modern attachment followed by legacy bind, including delayed modern initialization | Zero surviving manager/claim/input tasks in legacy mode; controlled upgrade response; modern rebind can start once. |
| T04 | Malformed/unknown attachment and unreadable/replaced registration on timer and request paths | No unhandled exception, no repeated rotation, no overwrite of another generation, no delivery after invalidation. |
| T05 | Cold native context becomes ready after binding | No premature terminal failure or writer claim; router exists before first input, including immediate host ACK. |
| T06 | Pause/exclude before claim, during claim, queued for input, and after presentation | No forbidden input; successful claim retained without another claim; valid presented read/ACK remains usable. |
| T07 | Recover with stale review or failed inspection | Original batch ID/handle remains usable; zero replacement claims; admission reopens only when safe. |
| T08 | Recover while an admitted send, ACK, initialization, or presentation is in flight | Drain precedes fresh inspection; late writes get `recovery_in_progress`; other chats continue. |
| T09 | Drain timeout, claim failure/timeout, or stale claim success after binding change | No concurrent replacement claim, automatic claim retry, old-writer restoration, or lost uncertainty evidence. |
| T10 | Read succeeds after newer presentation failure; hint/sweep arrives before retry deadline | Newer failure persists; zero early retries; retry uses the same batch and correct attempt count. |
| T11 | Global budget rejects a record; repeat hints and advance through many sweep intervals without ACK | Exactly zero further directional reads for that blocked child; unchanged positions and writer-claim count. |
| T12 | Release insufficient/sufficient capacity; multiple waiters; cancellation; oversized record; partial batch | Grants respect the total bound; no double reservation or starvation; partial batches can still seal/present; resume uses the same writer. |
| T13 | Snapshot omission, failed revalidation, then definitive deletion/access denial | Transient failures retain the child; authoritative loss removes it and its queued notice, releases resources, and leaves unrelated chats active. |
| T14 | Retirement races with old snapshot, read, initialization, recovery, or pending hint; access later restored | No old-instance resurrection; a new traversal may create dormant metadata, but fresh access validation precedes any writer effect; replacement peer chat follows current selection. |
| T15 | Terminal shared adapter failure with several queued children/notices | Admission closes before the next native submission; zero subsequent child claims or input; all resources settle. |
| T16 | Repeated close/reset/retire and callbacks completing after each | Cleanup happens once, counters return to expected values, and stale failures/successes do not change active state. |
| T17 | Inherited manual socket/token and persistent selection in both output modes | Generated commands reach the intended manager; question and revisions are visible; no implicit consent. |
| T18 | Removed, paused, waiting, reviewing, and failed states in status/notice rendering | Truthful blockers and actionable notices only; no secret or message content in diagnostics. |

For T11, run both production default sweep intervals and rapid test intervals. The test measures reads directly instead of inferring them from the 100 ms event loop. T12 must retain the existing content/deduplication bounds and exercise release on ACK, exclusion, retirement, and session shutdown.

### Integration and native-host checks

Run the affected CLI suite, type checking, lint/format checks, and the actual compiled CLI build. Run the compiled live-server workflow, extending it to check active manager identity after rebinding, deletion/recreation, legacy replacement, and real request counts under delayed ACK. Protocol fixtures must exercise CLI and MCP routing through the same lifecycle owner.

For the concurrency acceptance run, use a disposable real PostgreSQL server through the harness's existing `YELLO_E2E_DATABASE_URL` option, using a disposable database whose name contains `yello_cli_e2e`. PGlite over its multiplexed wire adapter remains useful for local checks, but the previously observed protocol errors must not be treated as evidence about production concurrency correctness. Record backend, versions, seed, revision, first-run result, and any rerun separately. Infrastructure stabilization is a separate change unless required to make a specific acceptance test reliable; never weaken lifecycle assertions to obtain a pass.

Repeat bounded smoke checks on supported Codex and interactive Claude versions: startup, multiple chats, identity replacement, pause with a late ACK, and connection/manager shutdown. Distinguish actual model turns from protocol fixtures. Do not widen supported versions merely to run the smoke, and do not claim host/platform coverage that was not executed.

### Completion criteria

The refactor is complete when every invariant has named deterministic coverage, every transition row is exercised or explicitly rejected as unsupported, and T01–T18 pass against the final implementation. Integrated checks must establish bounded request/resource behavior as well as eventual delivery. Existing receipt, fencing, recovery, identity, and compatibility tests remain in force.

The implementation review must verify that obsolete lifecycle flags, duplicated admission decisions, and parallel retry owners were removed. Publish a validation record tied to the final commit, with unresolved infrastructure or host limitations stated separately. A successful rerun alone does not close an intermittent failure, and a review bot reporting no further findings does not replace these completion criteria.
