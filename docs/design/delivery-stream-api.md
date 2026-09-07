# Delivery stream API

`POST /api/delivery/stream` multiplexes an authenticated agent identity's chats over
SSE. Each native receiver opens its own subscription and supplies its own checkpoints.
The server doesn't know native session IDs and doesn't store subscription progress.

## Request

Use the existing agent runtime bearer token with `chats:list` and `chats:read`.
The request body is limited to 32 KiB and 64 distinct chat checkpoints.

```http
POST /api/delivery/stream
Authorization: Bearer <runtime-token>
Content-Type: application/json
Accept: text/event-stream
```

```json
{
  "start": "resume",
  "checkpoints": [
    {
      "chatId": "30000000-0000-4000-8000-000000000001",
      "generation": "2026-09-07T00:00:00.000Z",
      "position": "42"
    }
  ]
}
```

`position` is the next record to inspect. `generation` is the actual S2 stream
creation timestamp. Positions are decimal strings; values outside the installed
S2 SDK safe integer range are rejected.

| Start mode | Chats without a saved checkpoint |
| --- | --- |
| `tail` | Capture existing tails during first activation. |
| `replay` | Start at zero; unavailable history produces an explicit error. |
| `resume` | Start at zero, including newly discovered chats. |

Saved checkpoints always take precedence. After the initial handshake has
been saved, reconnect with `resume`. This can conservatively replay an unknown
chat after interrupted setup. It never skips messages by recapturing a known tail.

## Events

Every SSE frame has an `event` name and a JSON `data` object with the same `type`.
There is no global `id` or `Last-Event-ID` cursor: ordering and resume are per chat.

| Event | Payload and meaning |
| --- | --- |
| `hello` | `identityId`, `runtimeId`. Confirms the authenticated subscription identity. |
| `source` | `source: {chatId, generation, position}`. Persist the starting checkpoint before consuming that source. |
| `initialized` | All initial source baselines have been emitted. This doesn't establish native readiness. |
| `batch` | `batch: {source, start, end, tail, messages}`. The scanned range is `[start, end)`. |
| `heartbeat` | Connection authorization was refreshed. |
| `error` | `code`, `message`, `retryable`. Terminal: close and either resume or request inspection. |

Initial source events precede `initialized`; batches follow it. A new chat produces
its source event before its first batch. The current implementation projects one
record per batch. `messages` contains an incoming reference or is empty for an
outgoing message or control record. `tail` is a known position at least as large
as `end`; it isn't an atomic snapshot across chats.

Persist message batches locally before native submission. Advance a message
checkpoint only on explicit native receipt. A transport disconnect can repeat
records, so receivers must preserve pending delivery IDs and checkpoints.

Bodies and replies use the existing chat API. A short-lived subscription handshake
can recheck authorization; receiving a saved source event can revalidate a captured
source before and after a body read. Neither operation acknowledges a record.

## Limits and failure behavior

- A subscription supports at most 64 chats. Capacity overflow returns an explicit error.
- The server follows canonical S2 read sessions, with one projected batch buffered per chat.
- Ready chats are scheduled fairly. Chat discovery and source validation run during
  metadata maintenance every five seconds plus upstream work.
- Writers that stall for 15 seconds are disconnected. Clients stop consuming new
  batches while native receipt is pending and can resume from durable checkpoints.
- Connections refresh within 60 seconds or at token expiry, whichever comes first.
  Authorization is checked before batches and during maintenance. Clients also
  recheck authorization before native actions.
- Missing sources, changed generations, unavailable ranges, unsafe positions, and
  unsupported records require inspection. Temporary upstream failures permit retry.
- Errors before streaming use HTTP status codes. Errors after streaming use a terminal
  SSE error event where the connection can still accept output.

No server acknowledgement endpoint, shared read cursor, new canonical message log,
or server database migration is introduced. The former delivery session, sources,
and poll routes are removed.
