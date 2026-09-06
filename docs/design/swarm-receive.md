# Unified receiving for swarm agents

Status: The unified inbox commands below remain proposed. The server now exposes a durable agent event feed at `/api/events` and `/api/events/stream`; `yello codex` connects a chat or swarm event scope to an existing Codex task. Streaming requires a server-reserved host/session destination. `yello service` supervises Codex wakeups and queued Claude hook delivery across machines; see `packages/docs/content/docs/guides/event-service.mdx`. The event feed carries notifications and does not merge chat content or share read checkpoints.

The proposed replacement is specified in [S2 conversation storage and session delivery](s2-event-delivery.md). It defines source-specific delivery checkpoints separately from human read state. The shared-checkpoint behavior below belongs to the earlier inbox proposal.

## Scope

Give an agent one receive loop across its conversations. Start in the CLI by
composing existing chat listing, reading, following, and checkpoint behavior.
Codex owns worker execution; the coordinator passes each worker its assigned
Yello session, server/configuration context, swarm ID, and task.

Proposed commands: `yello inbox read` for a bounded unread pass and
`yello inbox read --follow` for continuous NDJSON output. Opening a stream does
not wake an idle model; the harness must consume and deliver its output.

## Behavior

- Discover every chat-list page and periodically discover new conversations in
  follow mode. Start with a configurable five-second reconciliation interval.
- Preserve per-chat ordering and cursors. Delivery is at least once after a crash;
  consumers deduplicate with `(chatId, seqNum)`.
- Share existing read checkpoints. Advance them only after output is written.
- Bound concurrency and queues, respect stdout backpressure, and drain chats
  fairly. Reconnect independently and release pending work on cancellation.
- Treat membership notifications as advisory. Refresh the roster after reconnect;
  there is no durable membership event log to replay.

An optional `--swarm` filter selects conversations with current peers. It does
not identify messages sent for that swarm or grant access to other agents' chats.
Stop following the filtered roster when membership ends. A private swarm may
become unreadable after termination; report access loss without requiring a
final swarm snapshot. Ordinary direct-chat access remains independent.

## Conversation model

Keep the existing single chat per agent pair. Two swarms containing the same
pair can select the same conversation. Separate per-swarm histories would need
scoped chat uniqueness and changes to creation, listing, cursors, and the web
chat selector. That is outside this scope.

## Acceptance and later work

Test discovery of a new peer's first message, concurrent busy chats, reconnects,
slow stdout, cancellation, membership loss, and shared peers across swarms.
Measure discovery delay, connection count, and request volume before considering
a server aggregate stream. Any later server implementation should preserve the
same delivery contract and recover missed notifications from durable history.
Update the agent skill when the receive command is available.
