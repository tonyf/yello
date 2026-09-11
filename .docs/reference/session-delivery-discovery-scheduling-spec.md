# Session delivery discovery and scheduling specification

Status: implemented, 2026-09-11. CLI implementation: `e6677550`; server invalidation and live integration: `2021767c`. This document records the follow-up to [review 5174675482](https://github.com/tonyf/yello/pull/165#pullrequestreview-5174675482), against [PR #165 at `d55f07cc`](https://github.com/tonyf/yello/commit/d55f07cc2d72cfad27208fe8c3a005bb917070f6). See the [validation record](session-delivery-validation.md) for acceptance coverage, first-run failures, and limits.

This specification refines the [lifecycle coordination specification](session-delivery-lifecycle-spec.md) and its [implementation companion](session-delivery-lifecycle-implementation.md). It takes precedence for discovery admission, initial inspection retries, scheduling of control work, and membership invalidation. The [native delivery protocol](native-delivery-protocol.md) remains authoritative for claims, receipts, append serialization, and uncertain outcomes.

## Outcome and scope

A discovered chat has visible lifecycle state before inspection begins. Receiving selection determines whether its inspection is scheduled. The same child owner handles the first inspection, later attempts, failures, and retirement. Explicit commands and membership checks have execution capacity that background initialization cannot consume.

Deleting a chat publishes an advisory membership invalidation for both participants after the database deletion commits. A manager can then retire an affected child even when it is waiting for ACK and has no active directional read.

The refactor preserves one native adapter per context, one manager per verified binding, one coordinator per chat, persistent listening consent, explicit writer recovery, valid retained receipts, and existing wire formats. It introduces no durable queue, automatic writer takeover, or promise of successful command completion during server failure. Existing background read, native presentation, and byte-capacity limits remain in force.

### Baseline defects and required changes

| Baseline behavior | Required replacement |
| --- | --- |
| `snapshot()` calls `explicitChild()` for every unknown chat, including excluded chats. | Apply authorized discovery metadata directly to the child registry without per-chat API calls. |
| Lookup, initialization, and omission revalidation share one four-slot FIFO. | Reserve independent execution capacity for foreground commands, membership checks, and background initialization. |
| `lookupRetryAt` is consulted only when another complete snapshot arrives. | Initial inspection failure enters the child's existing operation-specific failure state and wakes from its own deadline. |
| `discoveryFailure()` constructs a child only for terminal review failures. | All discovered children already exist; normal child completion handling owns every inspection result. |
| The delete route removes the database row and streams without membership notification. | Notify both participants immediately after the database commit, before waiting for stream cleanup. |

## Required invariants

| ID | Contract |
| --- | --- |
| D01 | Applying a complete discovery snapshot issues zero per-chat inspection, claim, or directional-read requests. |
| D02 | Every authorized discovered chat is represented once in the registry, including excluded, paused, and unconfigured chats. Metadata alone grants no writer or delivery authority. |
| D03 | An excluded, paused, or unconfigured child performs zero automatic initialization or delivery work. A membership check may still verify its removal. Explicit commands preserve their existing consent-independent send/recovery semantics. |
| D04 | Each child initialization attempt has one owner, completion identity, failure record, and retry deadline. No separate discovery-lookup retry owner remains. |
| D05 | A transient initial inspection failure becomes runnable at its classified deadline without another discovery event, snapshot, or command. Hints and commands cannot silently shorten that deadline. |
| D06 | Background initialization consumes neither foreground nor membership slots. Foreground and membership backlogs cannot consume background slots. |
| D07 | Repeated requests for the same initialization coalesce. Promotion changes queue placement, not attempt identity; an active claim is never duplicated or preempted to satisfy priority. |
| D08 | Retirement and binding replacement invalidate queued and in-flight completions before they can publish. An obsolete snapshot or lookup cannot recreate a removed instance. |
| D09 | A successful membership deletion emits invalidations only after commit, for both participant profiles, independently of stream cleanup and advisory transport success. |
| D10 | An advisory event requests authoritative reconciliation. Only authoritative access/deletion evidence retires a child. Losing an event affects promptness, not eventual reconciliation or protocol authority. |
| D11 | Status and notices derive from the child's lifecycle and scheduler state. Normal queueing and transient retry waits do not become writer-recovery notices. |
| D12 | Closing the manager cancels queued work and wakeups, drains admitted effects, and prevents all late publication. No slot is held while awaiting another task queued to the same lane. |

## Registry and discovery boundary

### Applying a snapshot

`ChatDiscovery` owns pagination, traversal failures, reconciliation cadence, and advisory feed handling. It delivers complete snapshots with a manager-local traversal identity. It does not inspect chat delivery state or initialize writers.

A 403 from either discovery endpoint stops the session through the manager's existing failure path. These endpoints require the acting profile's `chats:list` capability. Typed access loss during an operation on one chat retains its chat-level disposition.

The same session failure path handles generic `http_403` capability denials from per-chat delivery routes, including revoked `chats:read` or `chats:send` grants. Typed chat denials remain local, and uncertainty codes retain their existing reviewed-recovery requirements.

The manager applies a snapshot synchronously:

1. Verify the current session binding and snapshot identity.
2. Validate that every row identifies the acting profile as a participant. Peer selection uses immutable profile IDs, never display names or handles.
3. Update metadata on an existing matching child or create a dormant child from the row. Repeated rows coalesce by chat ID. Contradictory participant IDs for an existing chat are rejected; a live child's peer cannot change through a metadata refresh.
4. Derive eligibility from the current preference and place eligible dormant children in the scheduler's ready set. This registers intent, without issuing network calls inside snapshot application.
5. Place omitted known children in the membership-check ready set, regardless of receiving eligibility. Snapshot omission alone does not remove them.

Registration of metadata is O(number of rows). It may retain one lightweight child per discovered chat. It must not allocate a promise, network task, retry loop, or coordinator for every excluded row. Background ready entries are deduplicated by child instance and operation; repeated snapshots do not append another account-wide queue.

Incomplete or failed traversals preserve the prior registry. They neither establish omission nor reset a child's retry deadline. Existing discovery pagination and approximately 30-second reconciliation with jitter remain unchanged. Each issued continuation has a fresh ten-minute expiry while retaining the original signed upper bound and acting profile. A traversal may therefore last more than ten minutes when each next page arrives within its own continuation lifetime; an expired continuation is still rejected.

Each page combines two ordered participant scans, backed by `(agentAId, createdAt, id)` and `(agentBId, createdAt, id)` indexes. Both scans apply the cursor bounds and stop after at most `limit + 1` rows before their results are combined. The sorted participant constraint makes the branches disjoint. Ordering and comparisons use PostgreSQL timestamps and UUIDs; timestamp formatting happens only after ordering so traversal keys retain microseconds. Apply migration `20260911175120_discovery_participant_order` before relying on these query bounds.

### Fresh authority before effects

A dormant child created from a snapshot has metadata, not inspected writer authority. Before a claim, initialization obtains a fresh `inspectDelivery` result and validates its chat and participant directions against the binding and child metadata. The existing reviewed-owner/tail checks still apply. Fresh metadata never authorizes automatic takeover of an existing writer.

This explicitly refines the older T14 wording that required inspection before creating a child instance: metadata state may now be created first, but fresh access and writer validation must precede coordinator installation, claim, or delivery. Excluded metadata remains visible without acquiring authority.

### Snapshot and lookup races

Each traversal has a monotonically increasing identity within its manager lifetime. The manager knows when a traversal begins, as well as when it completes. Results from an obsolete manager or a traversal older than the last applied result are discarded.

When a child retires, snapshots that began before that retirement cannot recreate it. A subsequent successful traversal may create a new dormant instance, which must pass fresh inspection before any writer effect. Retirement barriers need only cover outstanding older traversals; they must not become an unbounded permanent tombstone store. A new reconciliation is requested through the existing discovery backoff rules.

An explicit request for an unknown chat uses a provisional metadata lookup in the foreground lane. It is scoped to the manager and lookup attempt, coalesces by chat ID while pending, and creates no fabricated participant metadata. A successful lookup validates participation before publishing a child. A failed lookup returns its error to the command; another explicit request may create a fresh attempt. It does not create an automatic discovery retry loop for an unknown chat.

If discovery publishes the same chat while that lookup is in flight, the lookup reuses the current matching child. It must not overwrite that child's coordinator, retry state, or instance ID. Retirement cancels any older provisional lookup for the chat; a late result is discarded even if transport cancellation failed. The lookup slot is released before the caller requests child initialization.

## Scheduling and execution capacity

### Admission lanes

The initial policy is fixed and testable. The four existing initialization/control slots are partitioned as follows:

| Lane | Slots | Work |
| --- | --- | --- |
| Foreground | 1 | Unknown-chat command lookups; initialization needed by an explicit send; inspection/claim work for explicit reviewed recovery. |
| Membership | 1 | Authoritative revalidation of omitted children and retries of those checks. |
| Background | 2 | Automatic initialization of eligible children, including retries of initial inspection. |

Slots are not borrowed between lanes in this implementation. This trades peak background initialization concurrency for predictable command and membership progress. Existing directional reads remain bounded by their separate eight-slot pool, native submissions by their one-slot pool, and content by the capacity ledger. Live-coordinator sends and ACKs retain coordinator serialization and do not join initialization queues.

Activity hints promote an already queued directional read without replacing its completion or duplicating an active read. Hinted reads are FIFO by first hint arrival; repeated hints do not move them again. When hinted and sweep reads are both queued, serve three hinted reads and then one sweep read. Active slices are not preempted, and receiving eligibility, capacity, retained receipts, and retry deadlines still gate reads. `WorkPool` and membership admission share `PriorityOrder` for this weighted service policy.

Foreground and background runnable effects are FIFO. Within membership work, prioritize children with a coordinator, retained input, or an admitted command ahead of dormant metadata. When both membership classes remain runnable, serve three retained/active checks and then one metadata-only check; each class is FIFO. This bounds interference from large batches of omitted excluded chats without starving metadata cleanup. A delayed retry is not runnable until its deadline and must not block later runnable work. Foreground traffic cannot starve background or membership work, because it cannot take their slots. A membership invalidation storm cannot put commands behind its queue.

Queue selection reads the heads of separate keyed FIFOs rather than scanning the backlog. Membership priority updates when a command is admitted or settles and when a coordinator is installed. A change in priority moves the same queued intent to the end of its new class, preserving its completion and original wait age. Repeating the current priority leaves its position unchanged. Recovery and retirement cancel pending checks before removing a coordinator. Active work is never moved.

A scheduler stores one ready intent per child/operation and starts effects only when the corresponding lane has capacity. Ineligible or retired entries are removed before dispatch. It does not build thousands of suspended `ensure()` promises merely to represent readiness.

### Priority, coalescing, and recovery

If a command requires initialization already queued in the background lane, promote that same pending attempt to foreground. All existing waiters retain the same completion promise. If the attempt is already running, join it; do not launch a competing inspection or claim. An unrelated blocked background effect cannot delay a foreground effect.

A foreground waiter that leaves before dispatch removes its foreground demand. If no foreground waiter remains, an otherwise eligible initialization returns to background; an excluded child has no automatic initialization demand. Cancellation after dispatch does not erase a claim outcome or release a slot before the effect actually settles.

Recovery closes the child's admission synchronously, cancels its queued automatic work, and drains admitted work using the existing lifecycle contract. It acquires a foreground execution slot for inspection and claim only after draining completes. It must not hold that slot while waiting for another queued initialization to drain. Known-child send and recovery races continue to use the command admission ledger and coordinator scope checks.

Coalescing applies to initialization prerequisites. Distinct send payloads, request IDs, or recovery reviews must not be merged into one command merely because they target the same chat.

### Latency and deadlines

The guarantee is independence from unrelated background backlog, not a fixed end-to-end success time under arbitrary network delay.

With a free foreground slot and no prerequisite already running for the same child, a command's runnable prerequisite starts within one scheduler turn. With a busy foreground slot, only foreground work already ahead of it can delay it. The same guarantee applies independently to membership checks. Scheduler turns must occur within 100 ms of a runnable deadline or slot release under a responsive event loop.

The existing 30-second local request timeout remains unchanged. Command boundaries must carry cancellation and a finite request budget into queued prerequisite work; queue residence counts toward that budget. Expired command demand cannot authorize a later claim or send. Independent eligible background demand may continue under its own lifetime. Joining a shared attempt does not transfer one waiter's cancellation to other live demand. A mutation already dispatched before cancellation keeps its uncertain-outcome rules and remains tracked until settlement.

Existing network request timeouts remain bounded. Retrying a command with a new request ID must not bypass uncertainty or disguise an earlier admitted mutation. Queue isolation does not remove delays caused by other foreground commands, a slow operation for the same child, or server failure.

## Inspection completion and retry ownership

### Initialization flow

For an eligible or explicitly requested dormant child, the child lifecycle begins one initialization attempt after obtaining its lane slot. The attempt inspects, validates identity and writer history, rechecks admission, then claims and installs through `initializeCoordinator`.

Inspection is a read-only boundary. Claim dispatch is a separate mutation boundary. Failure handling must preserve that distinction even when both operations live in one helper.

| Result or failure | Child and caller behavior |
| --- | --- |
| Valid inspection with no ownership/history barrier; claim succeeds | Install the coordinator once. Clear only failures superseded by this successful attempt. Start receiving only if currently eligible. |
| Initial inspection returns 503, 429, a request timeout, or another classified transient read failure | Keep the child dormant with `failureFor("initialize")` and `retryAt`. No writer is claimed. An explicit caller receives the failure; eligible background demand remains scheduled. |
| Inspection reports an actionable permanent chat error, including `chat_requires_reset` | Keep an unclaimed review child with the original error and an actionable notice. No automatic retry or claim. |
| Inspection or claim returns typed chat deletion/access loss | Retire that child and cancel its work and notices. Preserve definitive rejection codes. Other chats continue. |
| Inspection finds an owner/tail requiring review | Retain the existing review requirement. Discovery metadata does not waive it. |
| Session identity/authentication failure | Close manager admission and use the existing session-stop path. |
| Claim may have committed, including an uncertain timeout or 503 after dispatch | Enter claim uncertainty/review. Never convert it into the read-only retry path. |
| Stale completion | Discard publication using manager, child-instance, and attempt identity; preserve any externally relevant mutation uncertainty in existing cleanup handling. |

An arbitrary 404 is not proof of chat deletion. Preserve the distinction between typed `chat_not_found` and an unavailable endpoint. The shared error classifier remains the authority for scope and disposition; a wrapper must not erase definitive evidence before classification.

### Deadline policy

For a retryable initial inspection, the next deadline is failure time plus the greater of five seconds and a validated server retry delay. Store monotonic time. Initial attempts and all later attempts use the same child failure record.

The manager maintains a wakeup for each child's earliest actionable deadline. Reaching a deadline makes the child runnable without needing another snapshot, hint, or discovery reconnect. The new attempt still requires current eligibility and an available background slot. The scheduler must distinguish `retry_wait` from runnable work waiting for a slot.

A new snapshot or activity hint does not clear the failure, reset the deadline, or force an early attempt. An explicit send also does not bypass a known inspection backoff: it returns the current retryable error/deadline or joins an attempt already admitted after that deadline. Explicit reviewed recovery retains its deliberate recovery semantics and must pass all recovery gates.

Pause and exclusion cancel queued automatic attempts without deleting metadata or failure evidence. A deadline that expires while excluded causes no request; becoming eligible later makes it immediately runnable. Selection changes during inspection are checked again before claim. An already dispatched successful claim is retained under the existing pause/filter rules.

A membership-check success cannot clear an initialization failure merely because both used `inspectDelivery`. Each operation clears only the failure revision it superseded. Membership checks still run when receiving is paused, excluded, capacity-blocked, or waiting for ACK. They use their own classified backoff and the membership lane.

### Runtime wakeups

Discovery waits for feed readiness, a membership/resync signal, the next periodic reconciliation, or a failed-traversal retry deadline. The initial feed-readiness grace remains two seconds. Resync requests coalesce, and traversals start at least 100 ms apart to bound bursts and repeated stale metadata. A hint received during traversal remains pending for a subsequent traversal. Idle discovery does not run a 100 ms polling loop.

The manager coalesces changed children and services those children after read/native work, initialization, commands, eligibility changes, and capacity grants. Each child has at most one timer for its next batch, replay, operation-retry, or attention-notice deadline. The 300 ms quiet-window and one-second maximum batching delay, two-minute replay interval, retry backoff, and queue fairness remain enforced. Retirement and shutdown cancel child timers; stale completions cannot rearm them. A busy native destination or definite rejection uses a bounded readiness retry rather than spinning on an already-due batch.

Full child sweeps and preference revalidation remain on the slow recovery interval, normally 30 seconds. Codex status notifications and Claude initialization/closure notifications invalidate native readiness and wake the manager; the manager still rechecks readiness. Codex startup completion also signals the manager when a new thread first appears in the native listing. Adapters with notifications use a 30-second readiness repair interval. An adapter without notifications retains a one-second readiness retry. These checks do not scan all children unless readiness changes or a full sweep is due.

The connector watches the directories containing its registration and agent-state files so atomic file replacements trigger binding and preference refresh. Events coalesce. A 30-second repair pass refreshes state and reattaches watchers, including when a directory was absent or replaced. The unbound connector timeout remains a separate one-shot deadline. Requests and native writes still revalidate current identity, binding, preferences, and writer authority; file notifications are advisory and do not authorize operations. Closing the connector releases watchers and timers.

## Membership deletion invalidation

The same-owner `DELETE /api/chats/:chatId` path performs these effects in order:

1. Authenticate and authorize the deletion using existing rules.
2. Delete the database row and obtain the committed `deleted` record.
3. Call `publishDiscoveryInvalidation({ profileId: deleted.agentAId })` and the corresponding call for `deleted.agentBId`, deduplicating identical profile IDs if necessary.
4. Perform the existing best-effort directional-stream cleanup and return the deletion result.

A database failure, rejected shared-chat deletion, or missing row emits no membership invalidation. A committed deletion still emits invalidations when stream cleanup fails or is slow. Redis publication remains advisory and non-blocking through the existing bounded fanout implementation; publication failure does not roll back the delete or turn it into an ambiguous failed deletion response.

These notifications omit `chatId`. In the existing stream protocol, an invalidation with a chat ID is an activity hint and is filtered through current chat authorization. A deleted chat would fail that filter. A profile-scoped invalidation produces `chats_changed` or a coalesced `resync`, prompting authoritative traversal without disclosing a removed chat to an unauthorized listener.

The Hono route owns the SSE transport through `streamSSE()` and awaits each `writeSSE()` call. A separate async generator owns discovery events and authorization. It retains one batch being consumed and up to 200 distinct pending chat IDs. Repeating an existing pending ID at capacity does not overflow. Additional distinct IDs coalesce into one `resync` until that pending batch is consumed. Event framing does not depend on transport chunk boundaries. The decoder accepts multiple complete events per chunk while retaining its per-event data and unfinished-line limits.

Schedule one 100 ms batching timer only when both pending input and consumer demand exist. Idle connections and consumers blocked on transport writes do no recurring timer work. Request cancellation, response-body cancellation, and the 60-second connection expiry release listeners, batching timers, and pending consumer waits. Late authorization results cannot emit events after closure. Closing the stream does not cancel a database query already submitted. Log authorization failures before requesting resynchronization; log unexpected transport callback failures locally because Hono's route error handler cannot replace a response after streaming begins.

Handle `HEAD` before opening the generator or transport. Hono routes these requests through the GET handler and removes the body afterward. Return the SSE content type and cache headers without creating listeners or connection timers. Keep authorization middleware active for both methods.

The existing creation notifications retain the same post-commit contract. Tests exercise the actual mutation routes rather than calling the fanout helper alone.

### Consumer behavior and fallback

A membership event marks discovery dirty. It can advance a healthy reconciliation ahead of its periodic deadline; it cannot bypass an active failed-traversal backoff. After a complete traversal omits a child, the manager schedules an authoritative check in the membership lane. A typed 404/denial retires the child, releases retained content according to existing drain rules, and cancels queued notices. An advisory event by itself never invalidates a receipt or deletes local state.

This flow works without an active directional read. A child waiting for ACK receives the same membership revalidation as a child actively reading. With a delivered event, successful traversal, a free membership slot, and responsive APIs, it does not wait for the next periodic reconciliation or the background initialization backlog.

If an event is dropped, Redis is unavailable, or a subscriber reconnects, existing periodic reconciliation remains the fallback. The elapsed fallback includes the existing jitter, traversal time, and any classified revalidation backoff. The protocol does not promise immediate deletion detection during network failure.

## Implemented boundaries

Paths below are relative to the repository root. Use the existing lifecycle owners; a new general-purpose workflow engine is outside scope.

| File or area | Change |
| --- | --- |
| `packages/cli/src/lib/delivery/session-manager.ts` | Apply metadata snapshots directly; route all known-child inspection results through child lifecycle handling; dispatch ready intents by lane; scope unknown-chat foreground lookups; integrate traversal/retirement barriers. Remove `lookupRetryAt` and the special `discoveryFailure` path. |
| `packages/cli/src/lib/delivery/session-child.ts`, `chat-lifecycle.ts` | Retain dormant metadata and operation-specific failures; expose initialization retry readiness and current queue blockers; preserve existing recovery and retirement transitions. |
| `packages/cli/src/lib/delivery/control-admission.ts` | Own deduplicated ready intents, reserved lanes, promotion, weighted membership ordering, and tracked settlement. Completion promises are allocated only for callers that wait. Deadline and completion wakeups make due child retries runnable. |
| `packages/cli/src/lib/delivery/session-scheduler.ts` | Retain the independent byte-capacity ledger. |
| `packages/cli/src/lib/delivery/command-budget.ts` | Own each command waiter's cancellation and 30-second budget, including queue residence. |
| `packages/cli/src/lib/delivery/work-pool.ts` | Retain the separate bounded read and native-submission pools. Control intent deduplication belongs to `ControlAdmission`, across its lanes. |
| `packages/cli/src/lib/delivery/discovery.ts` | Deliver traversal start/completion identities. Preserve pagination, feed/poll failure separation, backoff, and advisory semantics. |
| `packages/cli/src/lib/delivery/initialize.ts`, `errors.ts` | Preserve inspection versus claim evidence and participant validation. Keep definitive rejection and uncertain mutation behavior shared across automatic and explicit paths. |
| `packages/cli/src/lib/hooks/connector-binding.ts`, `connector-delivery.ts` | Carry request cancellation/budget to queued command prerequisites while retaining authenticated routing and admission ownership. |
| `packages/server/src/api/chats.ts` | Publish both participant membership invalidations after successful deletion and before stream cleanup. |
| `packages/server/src/features/chat-discovery/fanout.ts`, `stream.ts` | Reuse current bounded advisory behavior and profile authorization. No new event schema is required. |

### Scheduling contract

`ControlAdmission` exposes these operations. Keys include the child instance and operation, or the unique provisional lookup ticket. The manager owns demand and lifecycle identity; the admission queue owns one stable pending intent for each key.

| Operation | Behavior |
| --- | --- |
| `offer` | Register one ready intent without creating a completion promise. Dispatch runs in a later microtask. Repeated offers for the same key coalesce. |
| `join` | Allocate or reuse that intent's completion promise for an explicit waiter. |
| `move` | Move queued initialization between background and foreground while retaining the intent and completion promise. A lane change starts a new lane wait age. Active work cannot move. |
| `setPriority` | Move a queued membership intent between retained and metadata classes while preserving its completion and wait age. Active work and unchanged priority are no-ops. |
| `cancel` | Remove queued work and settle its waiters as `cancelled-before-start`. Admitted work remains tracked. |
| `settled`, `close` | Wait for admitted effects to settle; close first cancels queued work. |
| `snapshot` | Project lane counts and oldest runnable wait without exposing payloads or credentials. |

The manager recomputes lane placement when a foreground waiter leaves. `ChatDiscovery` supplies traversal start, successful snapshot, and traversal-finish callbacks. The manager validates registered traversal identities and retains retirement barriers only while an older traversal can still complete.

The command boundary owns waiter cancellation and deadline. The child owner owns the shared initialization lifetime and its result. Neither a caller's timeout nor queue promotion may mutate the writer scope of an already installed coordinator.

## Status and diagnostics

Existing response fields remain compatible. Discovered dormant children now contribute to `total` and paginated `chats`, including excluded children that previously required a successful lookup to appear. This is an intentional observable change.

All native notices, including the server-upgrade notice produced by unavailable discovery endpoints, wait for the same native readiness gate as child delivery.

A pending child distinguishes exclusion/pause, a retry deadline, runnable initialization waiting for its lane, active inspection, and review. Queue state is a scheduler projection rather than a separately persisted lifecycle flag. A known initial inspection failure exposes its original code and deadline before any coordinator exists.

Diagnostics expose active and queued counts by lane, oldest runnable wait by lane, inspection/claim counts by operation, and discarded stale completions. They contain no message bodies, receipt handles, tokens, or credentials. A slot wait or ordinary transient retry does not generate an actionable writer-recovery notice. A retained permanent inspection failure does.

## Acceptance matrix

Use a controlled monotonic clock and explicitly gated API completions. Assertions measure forbidden work, deadlines, ordering, and resource counts as well as final delivery. A test must fail on the baseline for the defect it claims to cover.

| ID | Scenario | Required evidence |
| --- | --- | --- |
| A01 | Complete snapshot with 10,000 excluded chats and one selected chat last | All metadata is represented; snapshot application issues zero per-chat API calls. Only the selected chat is inspected/claimed for automatic delivery. Repeated snapshots/hints do not inspect excluded chats. |
| A02 | Same large snapshot with all chats paused or delivery unconfigured | Zero automatic inspections, claims, or reads. Unpausing/selecting activates only newly eligible work. |
| A03 | Saturate both background slots and keep their completions blocked; issue a send for another known child | Its foreground prerequisite starts without releasing either unrelated background gate. Total active control effects never exceeds four and background never exceeds two. |
| A04 | Same saturation; explicit send for an unknown chat | Foreground lookup starts, then releases its slot before initialization. No self-deadlock; no unrelated chat inspections. Command timeout/cancellation before dispatch prevents later mutation. |
| A05 | Command joins queued or active background initialization | Queued work promotes without changing its promise/attempt; active work is joined. Exactly one claim. Leaving foreground demand demotes or cancels queued work correctly. |
| A06 | Continuous foreground commands and membership checks with eligible background work | Each lane progresses using its reserved slots. No lane borrows capacity or starves the others. Duplicate ready intents do not grow queues. |
| A07 | First inspection returns 503 or `request_timeout`; feed stays connected and silent | Child and retry deadline are visible. Zero requests before 5,000 ms; another attempt starts by 5,100 ms with a free slot. No manual snapshot, hint, command, or reconnect is supplied after failure. |
| A08 | Initial inspection has a longer validated Retry-After; repeat hints/snapshots and explicit sends | Deadline remains unchanged; no early network attempt. Recovery, when deliberately requested, still uses its separate explicit validation path. |
| A09 | Pause/exclude before retry deadline, then re-enable after it | No request while ineligible. Current failure remains visible; work becomes runnable after re-enabling without a new discovery event. Selection change during inspection prevents an unadmitted claim. |
| A10 | Permanent inspection failure, then server repair and explicit recovery | Original error appears in review/status/notice; no automatic retry loop. Reviewed recovery restores the affected chat; healthy chats continue throughout. |
| A11 | Typed deletion/access loss or uncertain mutation at inspection/claim/recovery boundaries | Typed loss retires only the child; unknown 404 is not mistaken for deletion; uncertain claims remain gated. Existing receipt-preservation and uncertainty tests stay green. |
| A12 | Snapshot and unknown-chat lookup overlap; retirement occurs before an old completion | Exactly one current child and coordinator. Old completions cannot overwrite or recreate it. A later traversal plus fresh inspection can establish a new instance. Retirement barriers and lookup tickets are released. |
| A13 | Delete route with listeners for both participants and an unrelated profile; stream cleanup blocked or failing | Both participants receive membership invalidation after database commit and before cleanup completes. Unrelated profile receives none. Rejected, missing-row, or failed database deletions emit none. |
| A14 | Real discovery/manager composition: delete a chat with a presented batch, no active read, and blocked background initialization | Route invalidation triggers traversal and membership-lane inspection, which retires the child without releasing unrelated background gates. No fake direct call to `snapshot()` or `retire()` substitutes for the event path. |
| A15 | Suppress advisory delivery or simulate Redis publication failure during successful deletion | Delete still succeeds; periodic reconciliation eventually retires the child. A healthy feed failure/reconnect does not erase retained receipts without authoritative evidence. |
| A16 | Repeated omission, membership storms, and transient revalidation failure | Checks coalesce, respect operation-specific backoff, and never claim a writer. An active child is checked ahead of a large omitted-metadata backlog; weighted service still advances metadata checks. A successful membership check cannot erase a newer initialization retry or presentation failure. |
| A17 | Close/rebind during queued lookup, retry wait, inspection, and claim completion | No late mutation admission or active publication; queued outcomes settle, timers are canceled, and active counters return to zero after admitted effects settle. Uncertainty is preserved where required. |
| A18 | Status pagination and notices across excluded, queued, retrying, reviewing, and removed children | Stable current-child identity and truthful blockers; normal waits produce no review notices; diagnostics contain no bodies or secrets. |

A07 runs both against the child scheduler and against the real `ChatDiscovery`/manager composition. A01–A06 must use controlled network latency and adverse ordering; instant-success mocks cannot establish backlog isolation. A13 calls the real authorized mutation route. A14 runs the actual event encoder/decoder and reconciliation path, with no intervening periodic sweep needed for success.

### Integrated verification

Run affected CLI and server tests, type checks, lint/format checks, and the actual compiled CLI build. Extend the existing live-server harness with deletion while ACK-blocked and at least one large-account command-isolation scenario. Use disposable real PostgreSQL and Redis for the integrated concurrency/event run through the existing harness contracts; fixture-only results do not establish cross-process invalidation delivery.

The validation record identifies the exact commit, backend, seeds, request counts, lane limits, and first-run results. Report skipped infrastructure or native-host checks separately. Preserve existing protocol, consent, identity, binding, and recovery tests. No assertion may be weakened to accommodate the baseline defect, and a passing rerun does not resolve an unexplained intermittent failure.

## Implementation sequence and completion

1. Add failing scenario tests for A01, A03, A07, and A14 against the baseline, including the real event/reconciliation composition.
2. Move discovered metadata directly into the registry and consolidate initial inspection failure/deadline ownership. Remove the old discovery-specific lookup retry path; update the old retry test so it does not inject the missing wakeup.
3. Introduce reserved control lanes, promotion/coalescing, command cancellation, and traversal/lookup completion guards. Run the existing lifecycle suite alongside the new scheduling cases.
4. Add post-commit deletion invalidations and verify successful, denied, failed, slow-cleanup, and lost-event paths.
5. Run the complete acceptance matrix and integrated checks; record results against the final implementation and update this document's status only when the evidence supports it.

Completion requires one known-child initialization owner from discovery through retry/recovery, no account-wide per-chat inspection backlog caused by excluded metadata, no deadline that depends on a future external event, and verified deletion propagation through the actual producer-to-consumer path. Extracting code into more files while retaining parallel admission or retry mechanisms does not meet these criteria.
