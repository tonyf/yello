# Session delivery lifecycle implementation blueprint

Status: implemented in the development branch at `861bb5f1`, 2026-09-10. This is the code-level companion to the [lifecycle coordination specification](session-delivery-lifecycle-spec.md). The implementation map below describes production code. The later TypeScript examples preserve the design blueprint: they illustrate contracts rather than duplicate the final classes. See [validation](session-delivery-validation.md) for results and limits.

The September 11 [discovery and scheduling refinement](session-delivery-discovery-scheduling-spec.md) adds metadata-first children, reserved control lanes, and automatic initial-inspection retries. The file map includes that refinement; the original design examples remain historical.

## Implemented file map

Paths are relative to `packages/cli/src/lib/`.

| File | Implementation |
| --- | --- |
| `hooks/session-lifecycle.ts` | `SessionLifecycle<T, R>` owns one tagged state, its epoch, replacement destination, and pending resource drain. It publishes the active manager before starting it. Failed cleanup keeps admission closed. |
| `hooks/binding-observation.ts` | `BindingObservation` and `refreshBinding` contain storage/ownership errors. Invalid attachment input clears the binding; replaced or unreadable registration ownership stops the connector without rotating another owner's file. |
| `hooks/connector-delivery.ts` | Routes through the active state, compares the complete binding, and prepares/disposes manager and authentication resources. The old manager, generation, initialization, failure, and legacy flags are gone. |
| `delivery/chat-lifecycle.ts` | `ChatLifecycle` owns phase, coordinator scope, per-operation failures, recovery admission, pre-claim restoration, and retirement. `session-child.ts` extends it with chat metadata and shared scheduling/status decisions. |
| `delivery/lifecycle-types.ts`, `errors.ts` | The injected monotonic clock, command admission/drain ledger, and typed failure classifier distinguish retry, review, retirement, session stop, and rejected operations. Protocol uncertainty takes precedence over HTTP retry status. |
| `delivery/session-scheduler.ts`, `work-pool.ts` | `CapacityLedger` reserves bytes for FIFO waiters before another read; `WorkPool` bounds reads and native input. Queued cancellation reports `cancelled-before-start`. |
| `delivery/control-admission.ts`, `command-budget.ts` | Deduplicate ready intents across reserved foreground, membership, and background lanes; track each command waiter's cancellation and finite budget independently of shared work. |
| `delivery/session-manager.ts` | Applies authorized metadata directly, admits effects through those owners, and wakes child retries. Fresh access checks precede writer effects; traversal and lookup identities prevent stale recreation. Recovery drains admitted work before inspection; retirement cancels queued work and releases accounting after admitted mutations settle. |
| `delivery/coordinator.ts`, `initialize.ts` | Preserve protocol authority and receipts. `advanceTime` explicitly seals batches, buffer deltas update capacity once, and the pre-claim callback marks the replacement boundary. |
| `delivery/discovery.ts` | Keeps snapshot and feed failures independent and prevents resync hints from bypassing a failed traversal's retry deadline. |

The final implementation uses direct resource handles and scoped closures rather than a generic event bus or resource registry. A session epoch guards connector preparation; manager lifetime and child UUID guard registry membership; coordinator scope guards writer replacement; a unique pending work object or admission promise identifies each effect. Pool keys include the child instance and operation class. Notice objects also have unique queue keys and must still be current immediately before input. These identities stay private to the owning process.

The generic event/effect unions below are design vocabulary. Production transitions are synchronous owner methods, and the existing connector/manager run their asynchronous effects. There is no global lock held over I/O. Batch contents, receipt handles, writer tokens, and append uncertainty remain in the coordinator.

Status adds phase, blocker, recovery/review reason, capacity wait, reserved bytes, classified operation faults, and stale-completion counters. Internal `retryAt` values use the manager's monotonic clock; `lastChecked` remains wall-clock milliseconds. Operational state is projected from owners rather than maintained as a second status machine.

## Original design layout

Paths in this table are relative to `packages/cli/src/lib/`. New modules stay inside the existing CLI package. No state-machine library, event bus, database, or public configuration option is required.

| File | Responsibility and exports |
| --- | --- |
| `delivery/lifecycle-types.ts` — new | Binding/instance/operation identities, tagged states, events, effects, and classified failures. |
| `hooks/session-lifecycle.ts` — new | Pure session transition functions and the session controller's synchronous admission/publication boundary. |
| `hooks/binding-observation.ts` — new | One contained read/parse pass producing `BindingObservation`; reuse existing storage and registration validators. |
| `delivery/chat-lifecycle.ts` — new | Child transitions, admitted-operation tracking, recovery tickets, and retirement. |
| `delivery/session-scheduler.ts` — new | Work decisions, deadlines, capacity ledger/grants, and integration with `WorkPool`. |
| `hooks/connector.ts`, `connector-delivery.ts` — existing | Own native resources, run session effects, parse/authenticate commands, and delegate lifecycle decisions. |
| `delivery/session-manager.ts` — existing | Own the child registry; dispatch typed child events and scheduler requests; expose status. |
| `delivery/coordinator.ts`, `initialize.ts` — existing | Retain protocol implementation. Add pure observations and explicit timing methods; preserve claim fencing and uncertainty classification. |

`session-child.ts` can become the resource wrapper used by `chat-lifecycle.ts` or be removed after its callers migrate. It must stop owning a second set of lifecycle flags. Effect execution stays close to the existing connector/manager rather than becoming a generic workflow engine.

## Types and resource ownership

The following TypeScript blocks form one illustrative module when concatenated. Import paths are relative to this document for checking; production modules use the repository's existing aliases. Exported types and port signatures are proposed interfaces. Ports describe the required behavior; the implementation map above identifies the concrete owners.

### Identity and failures

```typescript
import type { DeliveryCoordinator } from "../../packages/cli/src/lib/delivery/coordinator";
import {
  assertReviewed,
  initializeCoordinator,
  type DeliveryApi,
  type WriterReview,
} from "../../packages/cli/src/lib/delivery/initialize";
import type { NativeAdapter } from "../../packages/cli/src/lib/delivery/offer";

export type Id<K extends string> = string & { readonly idKind: K };
export type ManagerId = Id<"manager">;
export type CoordinatorId = Id<"coordinator">;
export type ChildId = Id<"child-instance">;
export type OperationId = Id<"operation">;
export type GrantId = Id<"capacity-grant">;

export type BindingKey = Readonly<{
  serverUrl: string;
  contextKey: string;
  profileId: string;
  runtimeId: string;
  assignmentRevision: string;
  credentialRevision: string;
  registrationGeneration: string;
}>;

export type OperationToken = Readonly<{
  sessionEpoch: number;
  childInstanceId?: ChildId;
  operationId: OperationId;
}>;

export type OperationKind =
  | "attach" | "initialize" | "read" | "present"
  | "send" | "ack" | "recover" | "retire" | "notice";

export type Fault = Readonly<{
  code: string;
  scope: "operation" | "chat" | "session";
  disposition: "retry" | "review" | "retire" | "stop";
  evidence: "not-dispatched" | "definite-rejection" | "may-have-committed";
  retryAt?: number; // Monotonic time, never a persisted wall-clock timestamp.
}>;

export type BindingObservation =
  | { kind: "current"; binding: BindingKey }
  | { kind: "changed"; candidate: BindTarget }
  | { kind: "replaced" }
  | { kind: "invalid"; fault: Fault };

export type BindTarget = Readonly<{
  mode: "modern" | "legacy";
  binding: BindingKey;
  requestId: OperationId;
}>;
```

`BindingKey` contains validated identity metadata, not credentials or registration/writer secrets. `BindTarget` is a parsed, authenticated request whose current storage authority must still be verified during attachment. A type assertion does not establish that authority. The duplicate-bind comparator explicitly compares mode and every `BindingKey` field, while request IDs identify callers to resolve or supersede.

Resource IDs point into private registries holding the actual runtime, adapter, coordinator, and abort scopes. They are never CLI arguments or new persisted records. Only lifecycle transitions publish IDs into routable states. Retired resources remain privately addressable for cleanup and outcome accounting until their admitted effects settle.

### Tagged states

```typescript
export type Retirement = Readonly<{
  managers: readonly ManagerId[];
  attempts: readonly OperationToken[];
}>;

export type AfterDrain =
  | { kind: "bind"; target: BindTarget }
  | { kind: "fail"; fault: Fault }
  | { kind: "close" };

export type SessionState =
  | { phase: "unbound"; epoch: number }
  | { phase: "attaching"; epoch: number; target: BindTarget; attempt: OperationToken }
  | { phase: "active"; epoch: number; binding: BindingKey; manager: ManagerId }
  | { phase: "draining"; epoch: number; drain: OperationToken;
      retiring: Retirement; next: AfterDrain; fault?: Fault }
  | { phase: "legacy"; epoch: number; binding: BindingKey }
  | { phase: "failed"; epoch: number; fault: Fault }
  | { phase: "closed"; epoch: number };

export type RetainedWriter =
  | { kind: "none" }
  | { kind: "valid"; coordinator: CoordinatorId }
  | { kind: "fenced"; coordinator: CoordinatorId }
  | { kind: "uncertain"; coordinator: CoordinatorId; operation: OperationId };

export type RecoveryPhase =
  | "gating" | "draining" | "validating" | "claiming" | "installing";

export type ChatPhase =
  | { phase: "dormant" }
  | { phase: "initializing"; attempt: OperationToken; reason: "listen" | "send" }
  | { phase: "live"; coordinator: CoordinatorId }
  | { phase: "recovering"; attempt: OperationToken; step: RecoveryPhase;
      previous: RetainedWriter; review: WriterReview }
  | { phase: "review"; fault: Fault; retained: RetainedWriter }
  | { phase: "retiring"; attempt: OperationToken; retained: RetainedWriter };

export type ChatState = Readonly<{
  chatId: string;
  peerId: string;
  instanceId: ChildId;
  sessionEpoch: number;
  lifecycle: ChatPhase;
}>;

export type ReadWait =
  | { kind: "none" }
  | { kind: "capacity"; position: string; bytes: number }
  | { kind: "grant"; id: GrantId; position: string; bytes: number }
  | { kind: "retry"; failedOperation: OperationId; at: number };
```

The parent union makes `legacy + active manager` unrepresentable. `previous` during recovery is a retained handle, not a second routable writer. The scheduler owns `ReadWait` by child instance. Selection, pause, native readiness, and protocol facts are read from their actual owners when computing admission; they are not independently writable copies in `ChatState`.

An invalidated child leaves the active map. Do not keep a permanent `removed` phase there. A cleanup registry may retain its `retiring` record while an admitted operation settles. A stale completion can access that record for cleanup but cannot publish it as a live child.

## Events, effects, and controller boundary

```typescript
export type PreparedBinding =
  | { mode: "modern"; binding: BindingKey; manager: ManagerId }
  | { mode: "legacy"; binding: BindingKey };

export type SessionEvent =
  | { type: "bind.requested"; target: BindTarget }
  | { type: "binding.observed"; observation: BindingObservation }
  | { type: "attach.prepared"; token: OperationToken; result: PreparedBinding }
  | { type: "attach.failed"; token: OperationToken; fault: Fault }
  | { type: "drain.completed"; token: OperationToken }
  | { type: "drain.failed"; token: OperationToken; fault: Fault }
  | { type: "host.closed" };

export type SessionEffect =
  | { type: "binding.prepare"; token: OperationToken; target: BindTarget }
  | { type: "resources.drain"; token: OperationToken; retiring: Retirement }
  | { type: "manager.start"; token: OperationToken; manager: ManagerId }
  | { type: "prepared.dispose"; token: OperationToken; result: PreparedBinding };

export type ChildEvent =
  | { type: "listen.changed"; preferenceRevision: string }
  | { type: "activity" }
  | { type: "initialize.completed"; token: OperationToken; coordinator: CoordinatorId }
  | { type: "work.failed"; token: OperationToken; work: OperationKind; fault: Fault }
  | { type: "capacity.denied"; token: OperationToken; position: string; bytes: number }
  | { type: "capacity.granted"; token: OperationToken; grant: GrantId }
  | { type: "access.lost"; token: OperationToken; fault: Fault }
  | { type: "recover.requested"; token: OperationToken; review: WriterReview }
  | { type: "recover.drained"; token: OperationToken }
  | { type: "recover.validated"; token: OperationToken; inspection: DeliveryInspection }
  | { type: "recover.claiming"; token: OperationToken }
  | { type: "recover.installed"; token: OperationToken; coordinator: CoordinatorId }
  | { type: "retire.completed"; token: OperationToken };

export type ChildEffect =
  | { type: "chat.inspect"; token: OperationToken; chatId: string }
  | { type: "chat.initialize"; token: OperationToken; chatId: string; reason: "listen" | "send" }
  | { type: "work.request"; token: OperationToken; work: "read" | "present" | "notice" }
  | { type: "chat.drain"; token: OperationToken }
  | { type: "chat.retire"; token: OperationToken; retained: RetainedWriter };

export type Transition<S, E> = Readonly<{ state: S; effects: readonly E[] }>;
export type DeliveryInspection = Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>;

export interface SessionEffects {
  launch(effect: SessionEffect, deliver: (event: SessionEvent) => void): void;
  containFault(error: unknown): void;
}

export interface SessionMachine {
  reduce(state: SessionState, event: SessionEvent): Transition<SessionState, SessionEffect>;
}

export class SessionController {
  constructor(
    private state: SessionState,
    private readonly machine: SessionMachine,
    private readonly effects: SessionEffects,
  ) {}

  snapshot(): SessionState { return this.state; }

  dispatch = (event: SessionEvent): void => {
    try {
      const change = this.machine.reduce(this.state, event);
      this.state = change.state; // Admission/router projection changes before effects start.
      for (const effect of change.effects) this.effects.launch(effect, this.dispatch);
    } catch (error) {
      this.effects.containFault(error);
    }
  };
}
```

These unions cover the illustrated lifecycle paths. Ordinary send/ACK and protocol completion events extend `ChildEvent` with their existing validated input/result types; do not introduce `payload: unknown` as an escape hatch. Boundary parsing belongs in the existing CLI/MCP handlers. Reducers are exhaustive over the final union, using `assertNever` in their default branch.

`launch` starts work and returns immediately. It must catch synchronous launch failures and asynchronous rejections and deliver a typed completion. Even a synchronously available result is delivered through a queued microtask after the current effect batch has launched; avoid reentrant transitions halfway through a batch. Before starting each effect, check its token against current admission. `containFault` is a nonthrowing final boundary that closes admission synchronously and initiates guarded cleanup; logging alone is insufficient.

No controller lock spans I/O. The resource registry tracks provisional resources from the moment they are allocated. Canceling an attachment attempt must dispose a manager that finishes construction later, even if its completion is no longer accepted by the state machine. A stale result is an instruction to clean up and account for effects, not permission to silently forget a dispatched mutation.

## Example: binding replacement and legacy downgrade

The reducer's bind branch normalizes replacement into a drain followed by attachment. A legacy attachment uses the same verification path but returns a `PreparedBinding` with no manager. Helpers shown here implement that branch and its successful completions; fault/observation branches follow the parent specification's transition table.

```typescript
export interface IdSource {
  operation(epoch: number): OperationToken;
}

export function sameBinding(a: BindingKey, b: BindingKey): boolean {
  return a.serverUrl === b.serverUrl && a.contextKey === b.contextKey &&
    a.profileId === b.profileId && a.runtimeId === b.runtimeId &&
    a.assignmentRevision === b.assignmentRevision &&
    a.credentialRevision === b.credentialRevision &&
    a.registrationGeneration === b.registrationGeneration;
}

export function requestBind(
  state: SessionState, target: BindTarget, ids: IdSource,
): Transition<SessionState, SessionEffect> {
  if (state.phase === "closed") throw new Error("native_connection_closed");
  if (state.phase === "draining") {
    if (state.next.kind !== "bind") throw new Error("native_connection_stopping");
    // Keep the drain token; changing it would orphan the in-flight drain completion.
    return { state: { ...state, next: { kind: "bind", target } }, effects: [] };
  }
  if (state.phase === "attaching" && state.target.mode === target.mode &&
      sameBinding(state.target.binding, target.binding)) return { state, effects: [] };
  if (state.phase === "active" && target.mode === "modern" &&
      sameBinding(state.binding, target.binding)) return { state, effects: [] };
  if (state.phase === "legacy" && target.mode === "legacy" &&
      sameBinding(state.binding, target.binding)) return { state, effects: [] };

  const epoch = state.epoch + 1;
  const retiring: Retirement = {
    managers: state.phase === "active" ? [state.manager] : [],
    attempts: state.phase === "attaching" ? [state.attempt] : [],
  };
  const drain = ids.operation(epoch);
  return {
    state: { phase: "draining", epoch, drain, retiring, next: { kind: "bind", target } },
    effects: [{ type: "resources.drain", token: drain, retiring }],
  };
}

export function sameOperation(a: OperationToken, b: OperationToken): boolean {
  return a.sessionEpoch === b.sessionEpoch && a.childInstanceId === b.childInstanceId &&
    a.operationId === b.operationId;
}

export function completeBindDrain(
  state: SessionState, token: OperationToken, ids: IdSource,
): Transition<SessionState, SessionEffect> {
  if (state.phase !== "draining" || !sameOperation(state.drain, token)) {
    return { state, effects: [] };
  }
  if (state.next.kind === "close") {
    return { state: { phase: "closed", epoch: state.epoch }, effects: [] };
  }
  if (state.next.kind === "fail") {
    return { state: { phase: "failed", epoch: state.epoch, fault: state.next.fault }, effects: [] };
  }
  const target = state.next.target;
  const attempt = ids.operation(state.epoch);
  return {
    state: { phase: "attaching", epoch: state.epoch, target, attempt },
    effects: [{ type: "binding.prepare", token: attempt, target }],
  };
}

export function completeAttachment(
  state: SessionState, token: OperationToken, result: PreparedBinding,
): Transition<SessionState, SessionEffect> {
  if (state.phase !== "attaching" || !sameOperation(state.attempt, token) ||
      state.target.mode !== result.mode || !sameBinding(state.target.binding, result.binding)) {
    return { state, effects: [{ type: "prepared.dispose", token, result }] };
  }
  if (result.mode === "legacy") {
    return { state: { phase: "legacy", epoch: state.epoch, binding: result.binding }, effects: [] };
  }
  return {
    state: { phase: "active", epoch: state.epoch, binding: result.binding, manager: result.manager },
    effects: [{ type: "manager.start", token, manager: result.manager }],
  };
}
```

The router resolves the manager from the controller's current `active` state for every request. It has no separately mutable `legacy` switch or active-manager pointer. The manager returned by preparation is dormant, with its routing methods registered but no discovery loop, claim, or native input started. Publishing `active` makes that route available before `manager.start` can present input.

The controller must revalidate storage authority immediately before accepting `attach.prepared`. A matching old token alone does not prove that another process has not changed the assignment since verification. If authority changed, dispatch the typed invalidation and dispose the provisional result. Failure or drain timeout does not execute `completeBindDrain`; retain the drain and its private handles until cleanup succeeds or the connector closes safely.

A request ledger outside these pure helpers resolves coalesced callers and rejects superseded bind callers. It does not own lifecycle decisions. A new bind while draining updates the desired target without restarting cleanup. Host closure or terminal invalidation overrides any pending bind and cannot be undone by a later completion.

## Example: recovery using the existing protocol initializer

Use the existing `initializeCoordinator` as the claim/creation boundary instead of copying its fencing logic into a reducer. Keep two identities separate: a recovery operation ticket ends with that request; a coordinator scope lasts for the entire installed coordinator lifetime.

```typescript
export type RecoveryTicket = Readonly<{
  token: OperationToken;
  chatId: string;
  review: WriterReview;
}>;

export interface CoordinatorScope {
  readonly id: CoordinatorId;
  assertCurrent(): void;
  receivingAllowed(): boolean;
  onFenced(): void;
}

export type DrainResult = { kind: "settled" } | { kind: "pending"; fault: Fault };

export interface RecoveryPorts {
  // Synchronous: sets recovering/gating and registers the ticket before returning.
  begin(chatId: string, review: WriterReview): RecoveryTicket;
  drain(ticket: RecoveryTicket): Promise<DrainResult>;
  assertCurrent(ticket: RecoveryTicket): void;
  reserveScope(ticket: RecoveryTicket): CoordinatorScope;
  // Synchronous final guard: invalidate the old route and record claim dispatch intent.
  enterClaim(ticket: RecoveryTicket, scope: CoordinatorScope): void;
  install(ticket: RecoveryTicket, scope: CoordinatorScope, value: DeliveryCoordinator): void;
  keepGated(ticket: RecoveryTicket, fault: Fault): never;
  fail(ticket: RecoveryTicket, error: unknown): never;
  // Releases request bookkeeping only; this must not unconditionally reopen admission.
  settleCaller(ticket: RecoveryTicket): void;
}

export type RecoveryEnvironment = Readonly<{
  api: DeliveryApi;
  adapter: NativeAdapter;
  contextKey: string;
  commandPrefix: string;
  now(): number;
}>;

export async function recoverChat(
  chatId: string, review: WriterReview, owner: RecoveryPorts, env: RecoveryEnvironment,
): Promise<void> {
  const ticket = owner.begin(chatId, review);
  try {
    const drained = await owner.drain(ticket);
    if (drained.kind === "pending") return owner.keepGated(ticket, drained.fault);
    owner.assertCurrent(ticket);

    const inspection = await env.api.inspectDelivery(chatId);
    owner.assertCurrent(ticket);
    assertReviewed(inspection, env.contextKey, ticket.review, true);

    const scope = owner.reserveScope(ticket);
    const coordinator = await initializeCoordinator({
      api: env.api,
      adapter: env.adapter,
      contextKey: env.contextKey,
      chatId,
      commandPrefix: env.commandPrefix,
      inspection,
      review: ticket.review,
      classifyConflict: true,
      now: env.now,
      assertCurrent: () => scope.assertCurrent(),
      receivingAllowed: () => scope.receivingAllowed(),
      onFenced: () => scope.onFenced(),
      beforeClaim: () => owner.enterClaim(ticket, scope),
    });
    owner.install(ticket, scope, coordinator);
  } catch (error) {
    owner.fail(ticket, error);
  } finally {
    owner.settleCaller(ticket);
  }
}
```

`begin` closes command and automatic-work admission atomically. It does not abort an admitted append. `drain` waits for the ticket's tracked initialization/writes/presentation work; a timeout records that work as still pending. `keepGated` rejects the caller while keeping the gate closed. Because its error passes through `fail`, that method must consult recorded drain/dispatch evidence rather than interpreting every exception as safe rollback.

`enterClaim` runs after inspection/review validation and immediately before `initializeCoordinator` dispatches its claim. It repeats binding, child-instance, and phase checks synchronously, invalidates the previous coordinator scope, and records claim intent in the ticket ledger. Conservatively treat subsequent failures as post-dispatch even if a local client error prevents the request from reaching the server. Existing API checks still validate identity after asynchronous signing and before network mutation.

`install` checks the ticket and scope and publishes the new coordinator. If superseded, it disposes the result, retains the claim outcome for cleanup/inspection, and rejects the original caller. The scope remains current after successful installation even when `settleCaller` retires the ticket. Never implement the installed coordinator's `assertCurrent` as “the recovery request is still running.”

`fail` uses this decision table:

| Recorded state | Transition |
| --- | --- |
| Drain still pending | Keep gated; do not claim or restore normal mutation admission. |
| Drain settled, claim not entered, original binding/access/writer still valid | Release the provisional scope; restore the original retained coordinator and derive current eligibility. |
| Claim entered | Retire the old route permanently; retain review/uncertainty state, release unpublished replacement resources, and require explicit recovery. |
| Session/child invalidated at any point | Update only that ticket's cleanup/outcome record. Never change the replacement session or a newly discovered child. |

A fenced original writer or a child that previously had no coordinator restores its prior review state, not `live`. Complete callers with existing structured errors; the plain `Error` strings in the binding example stand for those existing `CliError` mappings.

## Admission and resource interfaces

These methods replace direct access to a coordinator from each CLI, MCP, and scheduler call site. The controller owns gate checks; the coordinator retains receipt validation and its serial writer queue.

```typescript
export type BatchInput = Readonly<{ chat: string; batch: string; receipt: string }>;
export type SendInput = Readonly<{ chat: string; content: string; requestId: string }>;

export interface AdmissionLease {
  readonly token: OperationToken;
  assertCurrent(): void;
  // Synchronous handoff records writer-queue admission before invoking the callback.
  enterWriter<T>(run: (coordinator: DeliveryCoordinator) => Promise<T>): Promise<T>;
  settle(): void;
}

export interface CommandPorts {
  admit(chatId: string, operation: "send" | "ack"): AdmissionLease;
  ensureForSend(lease: AdmissionLease): Promise<void>;
  read(input: BatchInput): ReturnType<DeliveryCoordinator["read"]>;
}

export async function sendThroughController(owner: CommandPorts, input: SendInput) {
  const lease = owner.admit(input.chat, "send");
  try {
    await owner.ensureForSend(lease);
    lease.assertCurrent();
    return await lease.enterWriter((coordinator) => coordinator.send(input.content, input.requestId));
  } finally {
    lease.settle();
  }
}

export async function ackThroughController(
  owner: CommandPorts, input: BatchInput, reply?: string,
) {
  const lease = owner.admit(input.chat, "ack");
  try {
    return await lease.enterWriter((coordinator) => coordinator.ack(input.batch, input.receipt, reply));
  } finally {
    lease.settle();
  }
}

export interface LifecycleClock {
  now(): number;
  schedule(at: number, wake: () => void): () => void; // Returns cancellation.
}

export interface CapacityLedger {
  reserve(child: ChildId, position: string, bytes: number):
    | { kind: "granted"; id: GrantId }
    | { kind: "waiting" };
  // Converts reserved bytes into coordinator-owned buffered bytes exactly once.
  consume(grant: GrantId, actualBytes: number): void;
  cancel(grant: GrantId): void;
  releaseBuffered(child: ChildId, bytes: number): readonly ChildId[];
  retire(child: ChildId): readonly ChildId[];
  snapshot(): Readonly<{ buffered: number; reserved: number; waiting: number }>;
}

export type QueueOutcome<T> =
  | { kind: "completed"; value: T }
  | { kind: "cancelled-before-start" };

export interface LifecycleQueue {
  schedule<T>(key: string, run: () => Promise<T>): Promise<QueueOutcome<T>>;
  cancelQueued(key: string): void;
  drain(key: string): Promise<void>;
}
```

The admission lease registers a command before any await. `enterWriter` rechecks the current gate and instance synchronously before invoking the coordinator method. Recovery drains commands already dispatched into the writer queue. A send still waiting for initialization may be rejected at handoff when recovery starts; its lease must then settle so recovery can continue. There must be no cycle where recovery waits for a lease whose initialization waits for that same recovery to finish.

Capacity grants are unique, single-use ledger entries. Consumption cannot exceed the grant; an unexpected larger record must request additional capacity or end the slice without accepting/advancing it. `releaseBuffered` and `retire` report potentially runnable waiters; reopening a stream still requires a grant. Both methods are idempotent at the operation-token boundary to prevent a duplicate completion from releasing bytes twice. Coordinator accounting changes are committed with the matching accept/ACK/disposal event, not reconstructed from asynchronous snapshots.

A cancelled queued item has an explicit outcome. Rejections after dispatch carry their operation token and classified effect evidence through the event path. Queue keys encode `(session epoch, child instance, operation kind)`; the request ID is used when that operation must not coalesce with another caller. A cancellation result cannot publish a coordinator or resolve a send as successful.

## Call-site changes and replacement checklist

| Current pattern | Replacement |
| --- | --- |
| `ConnectorDelivery.manager`, `generation`, `failure`, and `legacy` independently determine routing | `SessionController.snapshot()` selects the only routable manager; private resource registry retains cleanup handles. |
| `NativeConnector.refresh()` catches an assertion, then reparses storage in `connectionReplaced()` | `observeBinding()` returns one typed observation inside a complete error boundary; dispatch that observation. |
| `SessionChild.failure`, `initializing`, and `recovering: Set<chatId>` overlap | Tagged `ChatPhase`, retained protocol handle, and operation ledger with one owner. |
| `scheduleChild`, `scheduleRead`, `schedulePresentation`, and `accept` independently infer blockers | Each asks the scheduler/controller for a typed admission decision; write-time checks reuse the same policy with fresh state. |
| `presentationDue` seals batches while being read | Pure snapshot plus explicit batch-deadline event invoking a coordinator timing method. |
| `WorkPool.cancel()` resolves indistinguishably from successful work | `QueueOutcome.cancelled-before-start`; publication requires a completed current operation. |
| Missing discovery child becomes an indefinite `childFailure` row | Authoritative chat-level denial transitions to retirement and removal; transient revalidation errors retain it. |
| Capacity rejection returns only `false` | Return/store typed wait metadata, release the slice, and require a ledger grant to reopen it. |
| Generic `.catch(childFailure)` chooses retry without knowing the operation boundary | Classify by operation kind, session/chat scope, dispatch evidence, and current operation identity. |

Keep the current transport/authentication and protocol tests. Add controller tests that drive the illustrated helpers directly, resource-runner tests with held/reordered completions, and end-to-end tests through both command paths. The blueprint's types should compile against the existing coordinator/initializer interfaces. Compilation establishes signature consistency only; the parent spec's T01–T18 establish behavior.
