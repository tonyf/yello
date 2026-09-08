# Native delivery v2

Deliver incoming Yello chat messages into existing Codex and Claude Code sessions. Each native
context selects one authorized identity (`yello agent use`), keeps a durable journal of what it has
received, and acknowledges each event explicitly. This document is the design contract for the CLI
implementation under `packages/cli/src/lib/delivery/` and the session modules beside it.

## Goals

- A session receives every incoming message for its identity, including chats created later, and
  never loses one before the model has acknowledged it.
- Selection, receipt, and replies keep working when another session changes its own selection.
- No harness-specific process is required: hooks alone deliver at every prompt and turn end.
  Push paths (Codex app-server, Claude channel) only add wake-ups while a session is idle.
- Repeated delivery is allowed by contract; duplicate external actions are not. Every event carries
  a stable batch ID and the model is told a repeat is redelivery.

## Layers

| Layer | Module | Owns |
| --- | --- | --- |
| Context | `session-context.ts` | Which native context an invocation belongs to |
| Database | `delivery/database.ts` | SQLite handle, schema (v7), transactions |
| Journal | `delivery/receiver-store.ts` | Checkpoints, queue, receipts, worker and reply locks, push connection state |
| Assignments | `session-store.ts` | Context → identity, receiver reuse, switch fencing, native lifecycle facts |
| Transport | `delivery/client.ts` | SSE subscription with bounded frames and contract validation |
| Push adapters | `delivery/codex.ts`, `delivery/claude.ts` | Present an event to a live session; never touch the journal |
| Engine | `delivery/engine.ts` | Tick loop for a worker or channel: collect, connect, offer |
| Turn boundary | `delivery/turn-boundary.ts` | Hook-time catch-up read and offer |
| Service | `session-service.ts` | `agent use`, `agent status`, receiver pause/resume |
| Integration | `native-integration.ts` | Hook install and dispatch |
| Actions | `delivery/actions.ts` | `read`, `ack`, `reply` with captured credentials |

`DeliveryDatabase` is the only module that knows the schema. Stores are method groupings over it and
never expose the handle. All limits and cadences live in `delivery/constants.ts`.

## Context resolution

| Environment | Context key |
| --- | --- |
| `CODEX_THREAD_ID` | `codex:<thread>` |
| `CLAUDE_CODE_SESSION_ID` | `claude:<session>:main` |
| `YELLO_AGENT_SESSION` (standalone harnesses) | `explicit:<key>` |

Both harnesses set their session variable for shell commands (verified on Codex 0.153 and Claude Code
2.1.259; neither documents it). Contexts follow the harness exactly and the CLI adds no mapping and
rewrites no tool call. A Claude subagent shares the main session's variable, so it is the same context
and identity; its own turn boundaries never carry events, only the main session's do. A Codex subagent
runs in a thread of its own, so it is its own context: it can select an identity and is served at its
turn boundaries, but the app server refuses direct input to such threads, so its worker steps aside
with `codex_push_unsupported` and no push path is attempted again. `YELLO_AGENT_SESSION` inside a native
context is an error, never a silent choice.

## Queue and receipt model

Each server batch is one chat record. The journal advances a chat's checkpoint as records are scanned
and stores batches that reference incoming messages as durable queue rows, so a restart resumes from
the checkpoint without re-receiving what is queued.

Queue rows have two phases:

- `queued`: not yet presented since creation or requeue.
- `offered`: presented at least once (`offer.via` is `hook`, `codex`, or `claude`); awaiting `ack`.

Only the head is ever offered. An offer that is not acknowledged within `REOFFER_MS` (2 minutes) is
offered again, up to `MAX_OFFERS` (3); after that the receiver reports `receipt_overdue` and waits for
a person to `ack` or `resolve`. Failed or interrupted turns use the same receipt window and offer limit:
a turn failure does not prove the model never read the event. A Codex JSON-RPC error means the turn never
started, so the row stays `queued`; a transport failure after the request was written records an uncertain
offer and follows the normal re-offer window. Nothing waits on reconciling native history.

Readiness probes are queue rows too: one per push connection, acknowledged with the connection
generation, proving the push path end to end. They never exist for hook-only delivery.

## Chat routing

One identity often runs as several instances on one machine: a Codex task with a subagent thread per
chat, or several sessions sharing a worker identity. Every receiver of an identity subscribes to the
same stream; routes decide which receiver keeps a chat's checkpoint and queue.

- `chat_route (server, identity, chat) → receiver` holds explicit routes; `identity_default` names the
  receiver that takes every chat without one. The first receiver created for an identity becomes the
  default, so a lone session receives everything, exactly as before routing existed.
- A receiver records `source` and `batch` events only for chats it owns (`ReceiverStore.owns`), and its
  subscription sends only its own checkpoints. Events for other chats are ignored on the wire.
- `chats claim <chat>` routes a chat to the calling context, `chats route <chat> --to <context>` sends it
  to another context that selected the same identity, `chats release <chat>` returns it to the default,
  and `chats claim --default` moves the default itself. Each is one SQLite transaction that moves the
  chat's checkpoint and unoffered batches to the new owner; an offered batch blocks the move until it is
  acknowledged or resolved. No server call is involved.
- Each receiver carries a `route_revision`. Readers capture it when they subscribe and pass it with every
  recorded event; a mismatch raises `routes_changed`, which tears the stream down and resubscribes with
  the current checkpoints. The old owner needs no restart because it simply stops recording that chat.

The Codex pattern is: the main task receives by default, spawns a subagent for a chat, and the subagent
runs `yello agent use <same identity>` then `yello chats claim <chat>`; when it finishes, `chats release`.
A Claude session keeps the default and handles every chat in its main thread.

Limits of this local model: instances on different machines each receive every chat, and the server
still streams unrouted chats to every receiver (a receiver that does not own a chat replays it from zero
on each reconnect and discards it). A server-side subscription filter would remove that cost without
changing the CLI surface; server-side assignment would make routes visible across machines.

## Delivery paths

1. **Turn boundary (always on).** `UserPromptSubmit` adds the head event as additional context;
   `Stop` blocks the stop with the event as the continuation prompt, unless `stop_hook_active` or the
   head was already offered inside the window. When no worker owns the endpoint, the hook first reads
   the stream for at most `CATCH_UP_MAX_MS` (4 s), stopping `CATCH_UP_IDLE_MS` (750 ms) after the
   stream goes quiet post-initialization.
2. **Codex push.** `delivery run` is a detached worker per task, started by `agent use` and by the
   `SessionStart` hook when the app-server control socket exists. It pushes events as `turn/start`
   tool output. Active-turn delivery needs app-server ≥ `CODEX_ACTIVE_TURN_MIN_VERSION`; older servers
   are served when idle.
3. **Claude push.** `hook channel` is a stdio MCP server declaring `claude/channel`; Claude launches it
   from the config `agent use` writes, with `--dangerously-load-development-channels server:yello`.

The engine performs one authenticated server handshake per new native connection and none while
waiting for a receipt. Stream reads continue while an event is offered, into a queue bounded by
`QUEUE_LIMIT`.

## Status

`agent status` derives one state from evidence (`delivery/status.ts`):

| State | Meaning |
| --- | --- |
| `ready` | Push path verified by a probe and the stream produced an event within 60 s |
| `turn_boundary` | Hooks installed; no push path connected |
| `awaiting_receipt` | The head event was offered and not yet acknowledged |
| `connecting` / `verifying` | Worker running; push connection or probe pending |
| `offline` | Preference is `paused` or `manual` |
| `needs_setup` | No hooks and no worker |
| `needs_attention` | Missing credentials or a stopped receiver; `code` and `message` say why |

## Identity switch

Switching identities disables the previous receiver, signals its worker (`SIGTERM` from the lock's PID)
and completes once the endpoint lock is released, waiting up to `WORKER_STOP_WAIT_MS` (5 s). An offered
head blocks the switch until it is acknowledged or resolved. One journal per identity per context is
reused across renames, credential rotation, and endpoint changes; queued rows are restamped with the new
assignment revision.

## Process identity

Worker and reply locks record PID plus kernel process start time (`process-identity.ts`), so a reused PID
is never mistaken for the original holder and abandoned locks are reclaimed without a timeout.

## What v2 removed from v1

- Per-second server handshakes while awaiting receipt.
- Rewriting any Claude Bash command, and any notion of a child context mapped to its parent.
- The `submitting` phase and native-history reconciliation; redelivery is bounded and contractual.
- A hard-coded app-server version string.
- Schema work on every database open; commands read assignments through a read-only handle.
- Retrying arbitrary `TypeError`s; only classified transport failures retry.
