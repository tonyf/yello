# Session delivery lifecycle implementation

Status: implemented in the development branch at `861bb5f1`, 2026-09-10. This is the code-level companion to the [lifecycle coordination specification](session-delivery-lifecycle-spec.md). The implementation map below describes production code. See [validation](session-delivery-validation.md) for results and limits.

The September 11 [discovery and scheduling refinement](session-delivery-discovery-scheduling-spec.md) adds metadata-first children, reserved control lanes, and automatic initial-inspection retries. The file map includes that refinement.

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

Production transitions are synchronous owner methods, and the existing connector/manager run their asynchronous effects. There is no global lock held over I/O. Batch contents, receipt handles, writer tokens, and append uncertainty remain in the coordinator.

Status adds phase, blocker, recovery/review reason, capacity wait, reserved bytes, classified operation faults, and stale-completion counters. Internal `retryAt` values use the manager's monotonic clock; `lastChecked` remains wall-clock milliseconds. Operational state is projected from owners rather than maintained as a second status machine.
