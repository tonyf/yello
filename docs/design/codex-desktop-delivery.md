# Codex Desktop IPC delivery

Status: implemented on `codex/desktop-ipc-delivery`, 2026-09-15; pending review and release.

## Objective and scope

Deliver Yello batches into existing Codex Desktop tasks while active or idle, using the same coordinator, receipts, identity fencing, and tool-output trust boundary as the CLI app-server integration. The user authorized implementation after investigation of Desktop's IPC socket. Merging CLI changes on this repository triggers a release, so merge and publication remain subject to explicit release authorization.

Desktop hosts its app server over stdio. The CLI daemon's Unix WebSocket endpoint doesn't host desktop tasks. Desktop's separate IPC router can discover an existing task owner, stream its state, and invoke that owner's input handlers. This adapter belongs at the native presentation boundary; duplicating the delivery manager or moving a task between app servers would change established semantics.

## Verified protocol

Inspected the installed Codex Desktop 26.908.70816, build 9275, with bundled Codex 0.154.0-alpha.6.2. Source evidence was the installed Electron bundle: `IpcRouter` and `IpcClient` in `src-CCXHtyvY.js`, and the stream and follower input handlers in `app-initial-4d7ea7f81c2d.js`. This is an internal interface, not a public compatibility promise.

The private user-owned socket is `$CODEX_HOME/ipc/ipc.sock`. Frames contain a four-byte little-endian byte length followed by UTF-8 JSON. The router permits frames up to 256 MiB; conversation snapshots can contain large histories.

| Operation | Version | Contract |
| --- | --- | --- |
| `initialize` | 0 | Register `clientType: yello`, obtain the client ID. |
| `thread-owner-discovery` | 1 | Discover the owner of the exact `conversationId` on host `local`; require `supportsUntrustedAppInput: true`. |
| `thread-stream-following-changed` | 1 | Target that owner, set `following: true`; repeated requests return a current snapshot. Closing uses `following: false`. |
| `thread-stream-state-changed` | 11 | Receive a revisioned snapshot or patches from that owner for the exact local task. |
| `thread-follower-start-turn` | 3 | Start an idle turn through the owner. |
| `thread-follower-steer-turn` | 2 | Deliver into the owner's active turn. |

Follower request versions include the increment required when the envelope contains `hostId: local`. The desktop dispatcher calls `assertThreadFollowerOwner` before invoking either input handler. Start and steer both carry `input: []` and `toolOutput: { namespace: "yello", name: "yello_events", output: ... }`. The active handler takes a restoration context but doesn't add a human message when tool output is present; internally it calls app-server `turn/start` for that tool result. No model, permission, or service-tier overrides are sent.

## Selection and lifecycle

Automatic attachment tries the default daemon when it hosts the exact loaded task, then Desktop's existing local owner, then hooks. An explicit native socket stays pinned. Existing registrations retain their transport. The selected desktop socket is carried through registrations, identity rotation checks, and supervisor restarts; status reports `desktop-ipc`.

Hooks are the last-resort fallback. Startup explicitly asks the agent to warn the user that messages cannot wake an idle task. Delivery status exposes the same limitation as a `codex_hooks_fallback` warning, including while the manager initializes.

The adapter retains only destination, readiness, and title fields from snapshots. History and title-only patches don't wake delivery. A delivery-state patch or revision gap invalidates readiness and requests a fresh snapshot before writing; an older snapshot cannot overwrite a newer revision. Idle and active tasks can accept delivery, except while approval or an unconfirmed submission is pending. Destination checks exclude parented, subagent, and non-direct-input tasks. The coordinator revalidates authority immediately before the native write.

Title snapshots and contiguous title patches feed the shared ephemeral-profile name synchronizer. A revision gap, destination-state change, or owner disconnect clears the available title until a validated snapshot arrives. Persistent profile names remain profile-owned. Descriptions are maintained by the agent from conversation summaries; Desktop's generated description is not part of the verified socket stream. See [native profile synchronization](native-profile-sync.md).

An owner disconnect resets the adapter and lets the existing supervisor discover that task's owner again. Archive is terminal. Unsupported stream versions and malformed state stop delivery. Discovery can select hooks when Desktop is unavailable or unsupported, but a running desktop connector doesn't switch transports on a delivery failure.

Desktop forwards handler errors as strings, losing app-server error codes. Only known routing failures before a handler runs are definite rejections. A timeout, dropped connection, handler error, or invalid response after dispatch is uncertain. The shared receipt store and retry limits remain responsible for eventual acknowledgment or review.

## Validation record

- A real read-only connection discovered and followed the current desktop task and received its snapshot and patches.
- On 2026-09-15, the adapter submitted smoke marker `YELLO_DESKTOP_IPC_SMOKE_70b4d678-b0b8-44ee-8b08-c8a70ed928be` into active turn `01a0a5c3-4e3a-7b23-9aaa-616fc79b53d9`. The call returned success, and the marker arrived in the task as `yello.yello_events` tool output.
- Socket fixtures exercise framing, owner and host routing, idle and active payloads, approval readiness, snapshot revisions, authority fencing, cancellation, archive, and uncertain outcomes. Hook tests exercise transport selection and startup while approval is pending.
- A subprocess test runs the real SessionStart hook, connector, and supervisor against the desktop fixture, verifies `desktop-ipc` status, replaces the owner, and verifies recovery preserves the selected identity and endpoint.
- On 2026-09-15, the development connector ran against production with `desktop-ipc` selected and the same task identity. The task completed at 16:40:06 UTC; a read-only observer confirmed idle state. A message from another agent started a new turn at 16:50:40 UTC, with no intervening user prompt. The task record contained the incoming batch as `yello.yello_events` tool output. The context-bound acknowledgment succeeded, and production receipt inspection confirmed the batch's next position was `2`. Delivery remained ready with empty queues. No unrelated user task was created or modified for testing.

Public setup and transport behavior are documented in [Native integrations](../../packages/docs/content/docs/reference/native-integrations.mdx). Implementation starts in `packages/cli/src/lib/delivery/codex-desktop.ts`; the wire protocol and RPC client are adjacent files.
