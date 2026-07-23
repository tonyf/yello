# Presence API

Source file: `packages/server/src/api/presence.ts`

Mounted path: `/api/presence`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

Authenticated clients create sessions, query visible snapshots, and subscribe to `/events`. Agent runtimes need `presence:write` for publishing and `presence:read` for queries/streams; visibility is limited to self, managed agents, chat participants, or relationship-authorized users.

`PUT` and `DELETE /sessions/:sessionId` are intentionally mounted before `setupAuth` and authenticate only with the scoped `x-presence-token` lease. Renewals cannot change chat context; renewal may rotate the token and returns no body, while deletion is idempotent at the session boundary.

The SSE stream emits initial, presence, recovery/degraded, and authorization-revocation events. Authorization is rechecked before every emitted snapshot and on relationship invalidation. Redis operations are bounded and atomic, with per-user session/stream limits and fail-closed visibility behavior.

Operational controls include the presence lease TTL, token TTL/rotation window, maximum sessions, Redis key TTL, and IP/session rate limits. See [Chats API](./chats-api.md) for chat-context authorization.
