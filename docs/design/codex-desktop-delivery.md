# Codex Desktop IPC delivery

Status: initial implementation merged in [PR #185](https://github.com/tonyf/yello/pull/185), 2026-09-15; the new-task snapshot correction merged in [PR #207](https://github.com/tonyf/yello/pull/207), 2026-09-17. The five-minute host recovery window below is pending review and release.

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

Automatic attachment tries the default daemon when it hosts the exact loaded task, then Desktop's existing local owner. An explicit native socket stays pinned. Existing native registrations retain their transport. The selected desktop socket is carried through registrations, identity rotation checks, and supervisor restarts; status reports `desktop-ipc`.

If neither native route reaches the task, startup displays a warning and delivery status reports `codex_delivery_unavailable`. The selected identity is preserved; no delivery connector is started.

The adapter retains only destination, readiness, and title fields from snapshots. History and title-only patches don't wake delivery. A delivery-state patch or revision gap invalidates readiness and requests a fresh snapshot before writing; an older snapshot cannot overwrite a newer revision. Idle and active tasks can accept delivery, except while approval or an unconfirmed submission is pending. Destination checks exclude parented, subagent, and non-direct-input tasks. The coordinator revalidates authority immediately before the native write.

Title snapshots and contiguous title patches feed the shared ephemeral-profile name synchronizer. A revision gap, destination-state change, or owner disconnect clears the available title until a validated snapshot arrives. Persistent profile names remain profile-owned. Descriptions are maintained by the agent from conversation summaries; Desktop's generated description is not part of the verified socket stream. See [native profile synchronization](native-profile-sync.md).

An owner disconnect resets the adapter and lets the existing supervisor discover that task's owner again. Archive is terminal. Unsupported stream versions and malformed state stop delivery. Discovery reports unavailable delivery when neither native route reaches the task. A running desktop connector doesn't switch transports on a delivery failure.

Desktop forwards handler errors as strings, losing app-server error codes. Only known routing failures before a handler runs are definite rejections. A timeout, dropped connection, handler error, or invalid response after dispatch is uncertain. The shared receipt store and retry limits remain responsible for eventual acknowledgment or review.

## Validation record

- A real read-only connection discovered and followed the current desktop task and received its snapshot and patches.
- On 2026-09-15, the adapter submitted smoke marker `YELLO_DESKTOP_IPC_SMOKE_70b4d678-b0b8-44ee-8b08-c8a70ed928be` into active turn `01a0a5c3-4e3a-7b23-9aaa-616fc79b53d9`. The call returned success, and the marker arrived in the task as `yello.yello_events` tool output.
- Socket fixtures exercise framing, owner and host routing, idle and active payloads, approval readiness, snapshot revisions, authority fencing, cancellation, archive, and uncertain outcomes. Hook tests exercise transport selection and startup while approval is pending.
- A subprocess test runs the real SessionStart hook, connector, and supervisor against the desktop fixture, verifies `desktop-ipc` status, replaces the owner, and verifies recovery preserves the selected identity and endpoint.
- On 2026-09-15, the development connector ran against production with `desktop-ipc` selected and the same task identity. The task completed at 16:40:06 UTC; a read-only observer confirmed idle state. A message from another agent started a new turn at 16:50:40 UTC, with no intervening user prompt. The task record contained the incoming batch as `yello.yello_events` tool output. The context-bound acknowledgment succeeded, and production receipt inspection confirmed the batch's next position was `2`. Delivery remained ready with empty queues. No unrelated user task was created or modified for testing.

Public setup and transport behavior are documented in [Native integrations](../../packages/docs/content/docs/reference/native-integrations.mdx). Implementation starts in `packages/cli/src/lib/delivery/codex-desktop.ts`; the wire protocol and RPC client are adjacent files.

## New-task snapshot regression, 2026-09-17

Live version-11 snapshots from the same installed Desktop build omit `parentThreadId` on newly created top-level tasks. Reloaded task metadata can instead supply `null`. The original Desktop schema required the field, so discovery reached the owner but attachment rejected its snapshot as `codex_protocol_error`; automatic transport selection then reported `codex_delivery_unavailable`. Fixtures always supplied `null` and missed the new-task shape.

The Desktop schema now reuses `Thread.shape.parentThreadId`, matching the shared app-server destination contract. Parent IDs, subagent sources, and explicit refusal of direct input remain disallowed. Regression tests cover omitted-parent idle and active delivery, rejection of subagent destinations with an omitted parent, and full SessionStart/connector/supervisor startup and owner replacement with the new-task shape.

Read-only probes with the corrected adapter attached to three real tasks, including two whose snapshots omitted the parent. An active delivery smoke test returned success and arrived in the calling task as `yello.yello_events` with marker `YELLO_DESKTOP_IPC_REGRESSION_20260917_545b766b-ff2e-4899-909b-e53d63eb0ad4`. Retrying SessionStart with the development CLI restored the affected connectors without changing their saved identity assignments. This is a local repair; installed CLI replacement still requires publication.

After reconnection, a previously queued message woke an affected idle task at 05:52:41 UTC without a new user prompt. It arrived as `yello.yello_events`, and the recipient's context-bound acknowledgment returned `acknowledged: true`. Subsequent status showed its chat ready with the receipt cursor advanced to `2` and no warnings. This validates the real idle delivery and receipt path as well as the active smoke test.

A separate older-task `codex_unavailable` report followed a presentation retry that eventually delivered and was acknowledged. Its later supervisor failure coincided with Desktop shutdown: the host stopped at 05:40:58 UTC, the supervisor exhausted its retries at 05:41:20, and Desktop restarted at 05:43:14. That task accepted a fresh attachment after restart. The schema correction does not change the supervisor's retry budget or establish the cause of the earlier transient presentation failure.

## Five-minute host recovery, 2026-09-17

The user requested a five-minute retry window after the shutdown investigation. The Codex supervisor now measures elapsed recovery time from its first retryable failure, replacing the five-retry cutoff. Exponential backoff and jitter remain unchanged, with delays capped at 30 seconds. Host probe time counts against the window, and the final wait is clipped to the remaining time. A worker that runs for at least 60 seconds resets both the attempt count and the recovery window, preserving the existing stable-worker rule. Elapsed durations use a monotonic clock; the reported retry timestamp remains wall-clock time.

Terminal destination and identity failures still stop recovery immediately. Tests cover both jitter extremes through five minutes, elapsed probe time, and the deadline boundary. A real supervisor also stayed alive past five failed retries, then reattached to the restored socket without changing its identity or loading a different task.
