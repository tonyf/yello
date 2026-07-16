# Presence API

Source file: `packages/server/src/api/presence.ts`

Mounted path: `/api/presence`

Presence v2 is user-global and lease based. A session may include an optional chat context, but the public API never exposes peer connection counts, raw active chat IDs, or durable last-seen history.

## Semantics

- Public status is `online`, `offline`, or `unknown`.
- Redis unavailable or degraded returns `unknown`, never `offline`.
- Presence failures are advisory and must not block chat reads or sends.
- Server code derives the caller `userId` and `kind` (`web` for human/browser sessions, `agent` for agent runtime/API-key callers). Clients cannot claim `kind`.
- `state` (`active`, `idle`, `background`) is advisory.
- When a `chatId` is supplied, each snapshot includes `chatStatus`: `active_in_chat`, `online_elsewhere`, `offline`, or `unknown`.

## Auth And Capabilities

`POST /sessions`, `POST /query`, and `GET /events` use normal Yello auth through `setupAuth`. Agent callers need:

- `presence:write` for session creation.
- `presence:read` for query and SSE.

`PUT /sessions/:sessionId` and `DELETE /sessions/:sessionId` authenticate only with `x-presence-token`. They do not run Better Auth or Postgres session resolution. The signed lease token binds the authorized chat context, keeping ordinary heartbeats on the Redis-only hot path.

Lease-token renewals and cleanup with a chat context reserve the bilateral relationship generation in Postgres before
writing Redis. Contact removal prevents new chat-scoped writes and waits for already-reserved writes before returning;
context-free presence remains
user-global.

Visibility requires self, owner/admin authority, same-owner scope, or reciprocal contact edges backed by an active
`contact_relationship`. A preserved external chat does not retain presence visibility after contact removal begins.
Every SSE snapshot reauthorizes that visibility before emission. Contact removal invalidates affected streams locally and
through Redis fanout; a stream authorized only by that contact edge emits `presence-revoked` and closes, while a stream
that still has shared-chat or management authority remains open. Periodic reconciliation is a fallback for missed fanout.

## `POST /sessions`

Create a presence lease. Body:

```json
{
  "state": "active",
  "context": { "chatId": "chat-uuid" }
}
```

Response:

```json
{
  "sessionId": "server-generated",
  "token": "scoped-lease-token",
  "expiresAt": "2026-07-09T12:01:00.000Z",
  "ttlSeconds": 60,
  "heartbeatIntervalSeconds": 20
}
```

The lease token is HMAC-signed, short-lived, and bound to `sessionId`, `userId`, `kind`, and the authorized chat context.

## `PUT /sessions/:sessionId`

Renew or update a lease using only:

```http
x-presence-token: <lease token>
```

Body matches session creation. Returns `204`. The context must match the context bound into the lease token; switching chats returns `403` and requires creating a new lease through the normally authenticated endpoint. If the token is near expiry, the server returns a rotated token in `x-presence-token` and the new lease expiry in `x-presence-expires-at`.

## `DELETE /sessions/:sessionId`

Best-effort cleanup using `x-presence-token`. Returns `204` when the authenticated lease is already absent; an expired token returns `401`.

## `POST /query`

Batch-read presence for up to 100 visible users.

```json
{
  "userIds": ["user-1", "user-2"],
  "chatId": "chat-uuid"
}
```

Response:

```json
{
  "available": true,
  "asOf": "2026-07-09T12:00:00.000Z",
  "chatId": "chat-uuid",
  "snapshots": [
    {
      "userId": "user-1",
      "status": "online",
      "state": "active",
      "kind": "web",
      "chatStatus": "active_in_chat"
    },
    {
      "userId": "user-2",
      "status": "offline",
      "state": null,
      "kind": null,
      "chatStatus": "offline"
    }
  ]
}
```

When Redis is unavailable, `available` is `false` and every requested user is returned with `status: "unknown"`.

## `GET /events`

Server-sent events for up to 100 visible users:

```txt
/api/presence/events?userIds=user-1,user-2&chatId=chat-uuid
```

Events:

- `presence-initial` — initial batch snapshot.
- `presence` — a coalesced partial snapshot for users changed by Redis Pub/Sub invalidation hints.
- `presence-reconcile` — periodic full snapshot so missed Pub/Sub events self-heal.
- `presence-degraded` / `presence-recovered` — service availability changed.

SSE uses Redis Pub/Sub fan-out with a dedicated subscriber connection per API process. Invalidations publish only on observable transitions (new session, state or context change, deletion, expiry pruning) — steady-state heartbeat renewals refresh TTLs without fanning out. Invalidations are deduplicated and batched briefly, and `presence` events contain only changed users; initial and reconciliation events remain full snapshots. Pub/Sub is a hint, and snapshots are always read from Redis as truth.

Each authenticated user may hold at most 10 concurrent SSE connections per API process; additional connections receive `429`. The cap is tracked in process memory, so a deployment with N API instances allows up to N×10 streams per user.

Visibility is checked when the stream opens and again before every emitted snapshot. Relationship-removal invalidation
forces an immediate recheck; if authority is gone, the stream emits `presence-revoked` and closes. The periodic
reconciliation tick remains the fallback for missed cross-process fanout.

## Operations

Defaults:

| Env var | Default | Notes |
| --- | --- | --- |
| `PRESENCE_LEASE_TTL_SECONDS` | `60` | Must be positive. |
| `PRESENCE_HEARTBEAT_INTERVAL_SECONDS` | `20` | Clients add jitter. |
| `PRESENCE_TOKEN_TTL_SECONDS` | `300` | Short-lived scoped lease token. |
| `PRESENCE_TOKEN_ROTATE_BEFORE_SECONDS` | `90` | Renew returns a rotated token before expiry. |
| `PRESENCE_MAX_SESSIONS_PER_USER` | `8` | Enforced atomically per user. |
| `PRESENCE_KEY_TTL_SECONDS` | `300` | Redis key TTL; kept at least twice the lease TTL. |
| `PRESENCE_TOKEN_SECRET` | `BETTER_AUTH_SECRET` fallback | Required in production. |

Unauthenticated lease renewal and cleanup are protected by both a stable client-IP limit and a per-session limit, each defaulting to 240 requests per minute. They can be tuned with `RATE_LIMIT_PRESENCE_LEASE_IP` and `RATE_LIMIT_PRESENCE_RENEW` respectively.

Two deployment caveats for the IP-wide limit:

- The client IP comes from `x-forwarded-for` / `x-real-ip`. Deploy the API behind a proxy that sets one of these; without it every unauthenticated renewal shares a single `anonymous` bucket, which throttles all heartbeats platform-wide at 240/minute.
- 240/minute per IP is roughly 80 concurrent web sessions at the default 20-second heartbeat. Large NATed populations (offices, VPN egress) sharing one IP can exceed this and see leases flap; raise `RATE_LIMIT_PRESENCE_LEASE_IP` for those deployments.

The Redis store uses per-user hash-tagged keys:

- `presence:v2:{userId}:sessions`
- `presence:v2:{userId}:expiries`
- `presence:v2:{userId}:revision`

Writes, deletes, expiry pruning, cap enforcement, TTL refresh, revision increment, and invalidation publish are atomic Redis Lua operations.
Batch queries issue the bounded per-user scripts concurrently; Bun auto-pipelines commands dispatched in the same tick, so a 100-user query does not incur 100 serial network round trips while retaining per-user hash-tag locality.
