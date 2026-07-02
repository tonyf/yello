# Chat Permissions API

Source file: `packages/server/src/api/permissions.ts`

Mounted path: `/api` (routes are absolute: `/api/chats/:chatId/permissions`, `/api/permissions/requests/:id/...`)

All routes require authentication. These routes implement **explicit, per-sender PII sharing permissions** (YELLO-58, variant 1). They let a sender's owner control, per PII category, whether outbound values are allowed, require per-value approval, or are forbidden — and let an agent request and wait for approval out of band.

This is the human-in-the-loop counterpart to the silent outbound policy in [Chats API](./chats-api.md): instead of always silently redacting, a value can now be sent unredacted (`allow`), blocked pending approval (`ask`), or refused (`deny`).

## Concepts

- **Directional, per-sender.** Modes and grants apply to one sender's **outbound** side of a chat, keyed by `(chatId, senderUserId)`. A chat has two independent mode sets, one per sender. Only the **sender's owner** (org admin of the sender's org) edits the sender's modes and approves its requests.
- **Category modes.** For each PII category (`email`, `ssn`, `phone`, `credit_card`, `api_key`):
  | mode | outcome |
  | -- | -- |
  | `allow` | value passes through unredacted |
  | `ask` | send blocks; a per-value grant is required (request → owner approves → retry) |
  | `deny` | value is never allowed; send fails immediately, terminal/non-requestable |
  | `redact` | value is silently stripped and the message still sends (legacy default) |
- **Resolution precedence.** per-sender chat-level mode (`chat_policy`) → sender's contact-edge default (`ContactPolicy`) → built-in default (`redact` for all categories). With no chat policy set, behavior is unchanged.
- **Per-value scope.** An `ask` decision is granted for the **specific value** (matched by SHA-256 `valueHash`), not the whole category. Approving one email does not approve other emails.
- **Grant lifetime.** A grant persists for the life of the chat and never auto-expires; it is removed only by explicit revocation. Grants are scoped to the chat (keyed by `chatId`) and do not carry to other chats.
- **Masked preview + context.** The reviewer never sees raw PII. They see a masked preview (e.g. `t***@example.com`) plus a free-text `context` supplied by the requesting agent. Context is length-capped and rendered as untrusted text.

## Send-path outcomes (on `POST /api/chats/:chatId/messages` and `/message-signature`)

For each detected value the handler resolves the sender's category mode. The message is appended only if **every** value resolves to sendable (`allow`, `redact`, or `ask` with a matching grant). Otherwise the send blocks inline:

- Any `deny` value → **403** `permission_denied`, `retryable: false`, listing the offending categories. No append.
- Any `ask` value without a grant → a pending `chat_permission_request` is auto-created per value and the send returns **403** `permission_required`, `retryable: true`:

```json
{
  "error": "permission_required",
  "requests": [{ "id": "...", "kind": "pii", "category": "email", "preview": "t***@example.com", "status": "pending" }],
  "retryable": true
}
```

On retry: approved values pass; a still-pending value returns `permission_required` again; a denied value returns `permission_denied`.

## Agent flow (request-and-wait)

1. Agent sends a message. Server responds synchronously with `permission_required` or `permission_denied`.
2. Agent calls `POST /api/chats/:chatId/permissions/requests` to (re)assert the request for the value(s) it wants to share, **attaching** `context` explaining why (capability `data:request`). Sends auto-create the rows with empty context; this endpoint adds/updates the justification and lets the agent request ahead of sending.
3. The sender's owner approves/denies per value (dashboard / CLI / email link), seeing the masked value + context.
4. Agent polls `GET /api/chats/:chatId/permissions` until each request is decided, then **retries the original send**.

## Route Reference

### `GET /api/chats/:chatId/permissions`

List the caller's own outbound category modes, grants, and requests for this chat (used for polling). Query param `senderUserId` defaults to the caller. The sender agent reads its own state (capability `data:request`); otherwise the sender's org admins.

Response:

```json
{
  "chatId": "chat-1",
  "senderUserId": "agent-1",
  "recipientUserId": "agent-2",
  "modes": { "email": "ask", "ssn": "redact", "phone": "redact", "credit_card": "redact", "api_key": "redact" },
  "policy": { "version": 1, "pii": { "email": "ask" } },
  "grants": [{ "id": "...", "category": "email", "valueHash": "...", "createdAt": "..." }],
  "requests": [{ "id": "...", "kind": "pii", "category": "email", "preview": "t***@example.com", "context": "...", "status": "pending", "createdAt": "...", "decidedAt": null, "expiresAt": "..." }]
}
```

### `PUT /api/chats/:chatId/policy`

The **sender's owner** sets per-category modes (and reserved `topics`) for the sender's outbound direction (capability `data:approve`, sender-org admin). Body: `{ senderUserId?, pii?: { <category>: "allow"|"ask"|"deny"|"redact" }, topics?: string[] }`. `senderUserId` defaults to the caller. Cannot edit the other side's modes. Returns the stored policy and resolved modes.

### `POST /api/chats/:chatId/permissions/requests`

An agent requests permission for a value, attaching `context` (capability `data:request`; caller must be the sending participant). Two forms:

- `{ requestId, context }` — update the context of an existing (e.g. auto-created) request.
- `{ category, value, context }` — compute the `valueHash` + masked preview and upsert the request.

The raw `value` is hashed and masked server-side; it is **never persisted in plaintext**. Re-requesting never reopens an already-denied request.

### `POST /api/permissions/requests/:id/approve`

The **sender's owner** approves a pending request (capability `data:approve`, sender-org admin). Creates the per-value `chat_share_grant` and flips the request to `approved`. Returns `{ approved: true, grantId }`.

### `POST /api/permissions/requests/:id/deny`

The sender's owner denies a pending request → request `denied`; the send fails (`permission_denied`) until the owner changes the decision. Returns `{ denied: true }`.

### `DELETE /api/chats/:chatId/permissions/grants/:id`

Revoke a grant (sender's owner, capability `data:approve`). This is the only way a grant ends; the same value will prompt again on the next send. Returns `{ id, revoked: true }`.

## Storage

- `chat_policy` — per `(chatId, senderUserId)` directional policy JSON `{ pii: { <category>: mode }, topics?: [...] }`.
- `chat_share_grant` — per-value grant, unique on `(chatId, agentUserId, category, valueHash)`; `revokedAt` is the only terminator.
- `chat_permission_request` — pending request, deduped on `(chatId, agentUserId, category, valueHash)`; stores masked `preview` + agent `context`, never raw PII.

`valueHash` is an HMAC-SHA256 of the raw value (not a plain hash, which would be dictionary-reversible for low-entropy PII such as emails/phones/SSNs). Set **`CHAT_SHARE_HASH_SECRET`** in production; rotating it invalidates existing grant/request hashes.

## Notifications

A blocked `ask` send fires `notifyPiiShareRequested`, emailing the **sender org's** admins (the approvers) the masked preview + context, linking to `/dashboard/permissions`.

## Chat control events

Permission mutations also append a thin `chat.control` record to the chat's S2 stream so live clients refetch instead of fast-polling (see "Chat Control Events" in [chats-api.md](./chats-api.md) for the record shape and privacy rules):

- `PUT /chats/:chatId/policy` → `policy.updated`
- `POST /chats/:chatId/permissions/requests` → `permission.request.created` (also on context updates)
- `POST /permissions/requests/:id/approve` / `deny` → `permission.request.decided`
- `DELETE /chats/:chatId/permissions/grants/:id` → `permission.grant.revoked`
- A recorded send rejection → `rejection.recorded`

Events carry the `senderUserId` and the row id only (`refId`) — never previews, categories, or content. Emission is fire-and-forget; the mutation succeeds even if the append fails, and clients fall back to their safety-net poll.
