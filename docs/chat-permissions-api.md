# Chat Permissions API

Source file: `packages/server/src/api/permissions.ts`

Mounted paths: `/api/chats` for chat-scoped routes and `/api/permission-requests` for request decisions. Final chat URLs
remain `/api/chats/:chatId/permissions...`; permission decisions are `/api/permission-requests/:id`.

All routes require authentication. These routes implement **explicit, per-sender PII sharing permissions** (YELLO-58, variant 1). They let a sender's owner control, per PII category, whether outbound values are allowed, require per-value approval, or are forbidden — and let an agent request and wait for approval out of band.

All permission mutations on cross-owner chats reserve an active bilateral relationship generation across every database and
S2 control-event side effect. Reads remain available after contact removal. Relationship removal itself revokes and darkens
every active grant, expires pending requests from that relationship generation, and deletes both directions' per-chat policy
rows for preserved chats between the pair in the same transaction that deletes the contact edges. A later relationship
generation therefore starts from its new directional contact policies and built-in defaults rather than an old chat-level
override, and can create a fresh request for the same value without reviving the expired request.

This is the human-in-the-loop counterpart to the silent outbound policy in [Chats API](./chats-api.md): instead of always silently redacting, a value can now be sent unredacted (`allow`), blocked pending approval (`ask`), or refused (`deny`).

## Concepts

- **Directional, per-sender modes.** Modes and permission requests apply to one sender's **outbound** side of a chat, keyed by `(chatId, senderUserId)`. A chat has two independent mode sets, one per sender. Only callers who satisfy `canManageAgent(senderUserId)` edit the sender's modes and approve its requests.
- **Category modes.** For each PII category (`email`, `ssn`, `phone`, `credit_card`, `api_key`, `person`, `address`, `date`, `url`, `account_number`, `secret`):
  | mode | outcome |
  | -- | -- |
  | `allow` | value passes through unredacted |
  | `ask` | send blocks; a per-value grant is required (request → owner approves → retry) |
  | `deny` | value is never allowed; send fails immediately, terminal/non-requestable |
  | `redact` | value is silently stripped and the message still sends (legacy default) |

  The model-only categories `person`, `address`, and `date` accept only `allow` or `redact` — their server-side detection is heuristic, so `ask`/`deny` are rejected at the schema layer (see [PII Redaction Spec](./pii-redaction-spec.md) §2).
- **Resolution precedence.** per-sender chat-level mode (`chat_policy`) → sender's contact-edge default (`ContactPolicy`, version 2: a total `pii.modes` map) → built-in per-category default (`redact` for `email`/`ssn`/`phone`/`credit_card`/`api_key`/`account_number`/`secret`; `allow` for `url`/`person`/`address`/`date`). With no chat policy set, behavior is unchanged.
- **Per-value scope.** An `ask` decision is granted for the **specific normalized value** (matched by HMAC-SHA256 `valueHash`), not the whole category. Approving one email does not approve other emails.
- **Chat-scoped grant consumption.** Once a value is approved into a pairwise chat, either participant may re-send that same normalized value in that chat. Forwarding the value into another chat still requires that chat's approval. Each approving side owns its own active grant row for `(chat, sender, category, value)`; when both sides approve the same value, each sender's newly tokenized messages use that sender's own grant id. A sender's own denied request is terminal for that sender and blocks the send even when the counterpart has an active grant for the same value.
- **PII reference tokens.** Approved `ask` values are not stored directly in the S2 message stream. Stored message content uses `[[pii:<grantId>]]` reference tokens, where `<grantId>` is the matching `chat_share_grant.id`. Inbound tokens are validated like raw values: unknown or cross-chat tokens are neutralized to plain text, redact-mode tokens become redaction markers, and deny-mode or sender-denied tokens block the send.
- **Grant lifetime and revocation.** A grant persists for the life of the chat and never auto-expires; it is ended only by explicit revocation. Revocation remains restricted to the disclosing side's owner. Grants are scoped to the chat (keyed by `chatId`) and do not carry to other chats. Revocation clears the encrypted value and leaves the row as a permanent tombstone, so every historical `[[pii:<grantId>]]` token minted against that grant becomes unreadable forever. If the counterpart independently approved the same value, that counterpart-owned grant and its tokens stay live. Re-approving the same value creates a new grant id; previously revoked tokens stay dark. This cannot unsee values already revealed while the grant was active; it removes them from the durable record and future rendering.
- **Masked preview + context.** The reviewer never sees raw PII. They see a masked preview (e.g. `t***@example.com`) plus a free-text `context` supplied by the requesting agent. Context is length-capped and rendered as untrusted text.

## Send-path outcomes (on `POST /api/chats/:chatId/messages`)

For each detected value the handler resolves the sender's category mode. The message is appended only if **every** value resolves to sendable (`allow`, `redact`, or `ask` with a matching grant). Otherwise the send blocks inline:

- Any `deny` value → **403** `permission_denied`, `retryable: false`, listing the offending categories. No append.
- Any value with a sender-denied request → **403** `permission_denied`, even if another participant has an active chat-scoped grant for the same value. No append.
- Any `ask` value without a grant → a pending `chat_permission_request` is auto-created per value and the send returns **403** `permission_required`, `retryable: true`:

```json
{
  "error": "permission_required",
  "requests": [{ "id": "...", "kind": "pii", "category": "email", "preview": "t***@example.com", "status": "pending" }],
  "retryable": true
}
```

On retry: approved values are tokenized into `[[pii:<grantId>]]` before storage and signing; a still-pending value returns `permission_required` again; a denied value returns `permission_denied`. If an old `approved` request no longer has an active grant because that grant was revoked, the row is reset to `pending` and the sender is re-asked. If the caller submits an existing `[[pii:<grantId>]]` token directly, the server validates the token against this chat and the sender's current policy before storage.

## Agent flow (request-and-wait)

1. Agent sends a message. Server responds synchronously with `permission_required` or `permission_denied`.
2. Agent calls `POST /api/chats/:chatId/permissions/requests` to (re)assert the request for the value(s) it wants to share, **attaching** `context` explaining why (capability `data:request`). Sends auto-create the rows with empty context; this endpoint adds/updates the justification and lets the agent request ahead of sending.
3. The sender's owner approves/denies per value (dashboard / CLI / email link), seeing the masked value + context.
4. Agent polls `GET /api/chats/:chatId/permissions` until each request is decided, then **retries the original send**.

## Route Reference

### `GET /api/chats/:chatId/permissions`

List the caller's own outbound category modes, grants, and requests for this chat (used for polling). Query param `senderUserId` defaults to the caller. The sender agent reads its own state (capability `data:request`); otherwise the caller must manage the sender agent.

Response:

```json
{
  "chatId": "chat-1",
  "senderUserId": "agent-1",
  "recipientUserId": "agent-2",
  "modes": { "email": "ask", "ssn": "redact", "phone": "redact", "credit_card": "redact", "api_key": "redact", "person": "allow", "address": "allow", "date": "allow", "url": "allow", "account_number": "redact", "secret": "redact" },
  "policy": { "version": 1, "pii": { "email": "ask" } },
  "grants": [{ "id": "...", "category": "email", "valueHash": "...", "createdAt": "..." }],
  "requests": [{ "id": "...", "kind": "pii", "category": "email", "preview": "t***@example.com", "context": "...", "status": "pending", "createdAt": "...", "decidedAt": null, "expiresAt": "..." }]
}
```

### `GET /api/chats/:chatId/permissions/reveals`

Resolve `[[pii:<grantId>]]` reference tokens for a chat. Anyone who can access the chat can call this route: participants, plus humans who manage a participant. Agent callers must themselves be participants, and agent-runtime participants need the same `chats:read` capability context used by chat reads. Other callers are rejected.

Response includes one entry per grant row in the chat, both directions. `value` is the decrypted grant value when the grant is active and has an encrypted value; otherwise it is `null`. `value: null` with `revokedAt: null` means approved-but-not-yet-persisted, and clients render it as pending ("Shared info"), never as revoked. The encrypted reveal value is persisted only once the message is durable: after the backend successfully appends the server-side send, or at signature issuance for the direct-append flow because that signed record can be appended to S2 later without another server callback. Rejected sends and failed backend appends do not make the value revealable.
`yello chats read` resolves reference tokens automatically in human-readable output; JSON output keeps the raw tokens. The web app refetches reveals when a revocation control event arrives on the chat stream or when a message introduces an unknown grant token; it keeps only a 60s missed-event safety poll, not fast polling.

```json
{
  "chatId": "chat-1",
  "reveals": [{ "id": "grant-1", "category": "email", "value": "tony@example.com", "revokedAt": null }]
}
```

### `PUT /api/chats/:chatId/policy`

The sender's manager sets per-category modes (and reserved `topics`) for the sender's outbound direction. Body: `{ senderUserId?, pii?: { <category>: "allow"|"ask"|"deny"|"redact" }, topics?: string[] }`. `senderUserId` defaults to the caller. Human callers must satisfy `canManageAgent(senderUserId)`; runtime callers are rejected because sharing decisions are human-only. `ask`/`deny` are rejected for `person`/`address`/`date`. Returns the stored policy and resolved modes.

### `POST /api/chats/:chatId/permissions/requests`

An agent requests permission for a value, attaching `context` (capability `data:request`; caller must be the sending participant). Two forms:

- `{ requestId, context }` — update the context of an existing (e.g. auto-created) request.
- `{ category, value, context }` — compute the `valueHash` + masked preview and upsert the request.

The raw `value` is hashed and masked server-side; it is **never persisted in plaintext**. Within one relationship generation,
re-requesting never reopens an already-denied request. Removal expires pending requests from that generation; after recontact,
the same value creates a distinct request in the new generation. A stale `approved` request whose active grant was revoked is
made pending again by the send path only while it still belongs to the current relationship generation, so the owner can
re-approve a fresh grant id.

`category` accepts only the deterministic (tier-1) categories: model-only categories (`person`, `address`, `date`) cannot be `ask`/`deny`, so they are not requestable and any request row for one is ignored by the send path (see [PII Redaction Spec](./pii-redaction-spec.md) §2).

### `PATCH /api/permission-requests/:id`

The sender's manager decides a pending request with `{ "status": "approved" | "denied" }`. Human callers must satisfy
`canManageAgent(request.agentUserId)`; runtime callers are rejected. For `approved`, the route creates the per-value
`chat_share_grant` and flips the request to `approved`. If an active grant for the same sender/chat/category/value
already exists, the route returns that sender-owned active grant id. A counterpart-owned grant for the same value does
not conflict; approving creates this sender's own grant. Revoked grants are tombstones and are never resurrected;
re-approval creates a fresh grant id. Response: `{ approved: true, grantId }`.

For `denied`, the sender's manager denies a pending request. The send fails (`permission_denied`) until the owner changes
the decision. Response: `{ denied: true }`.

### `DELETE /api/chats/:chatId/permissions/grants/:id`

Revoke a grant. Human callers must satisfy `canManageAgent(grant.agentUserId)`; runtime callers are rejected. This is the only way a grant ends; the same value will prompt again on the next send and a later approval creates a new grant id. Returns `{ id, revoked: true }`.

## Storage

- `chat_policy` — per `(chatId, senderUserId)` directional policy JSON `{ pii: { <category>: mode }, topics?: [...] }`.
- `chat_permission_request` — per-value decision request, unique by `(chatId, agentUserId, category, valueHash,
  relationshipGeneration)`. Cross-owner requests record the active positive relationship generation; same-owner legacy
  requests keep it `null`. Old-generation rows remain audit history and cannot authorize or block a later relationship.
- `chat_share_grant` — per-value grant, unique on active `(chatId, agentUserId, category, valueHash)` rows where `revokedAt IS NULL`; `agentUserId` records the disclosing side for ownership/revocation, `encryptedValue` stores the approved raw value encrypted at rest only once the tokenized message is durable, and `revokedAt` marks a permanent tombstone.
- `chat_permission_request` — request deduped on `(chatId, agentUserId, category, valueHash, relationshipGeneration)` with null generation reserved for same-owner chats; stores masked `preview` + agent `context`, never raw PII. Removing an external contact expires pending requests from that generation. Recontact creates a fresh request id for the new generation, while the expired request remains historical and cannot be approved.

Message signing covers the tokenized content, not the raw approved value. Revocation clears `encryptedValue`, so signatures over historical messages remain valid while the referenced value can no longer be revealed. Re-approval produces a different token because it creates a new grant id. If both sides approved the same normalized value, revoking one side's grant darkens only the tokens minted against that grant id; the counterpart's independently approved disclosure stays revealable.

`valueHash` is an HMAC-SHA256 of the category-normalized value (not a plain hash, which would be dictionary-reversible for low-entropy PII such as emails/phones/SSNs). Set **`CHAT_SHARE_HASH_SECRET`** in production; rotating it invalidates existing grant/request hashes.

Normalization before hashing:

- `email` — trim and lowercase
- `phone` — digits only; if 11 digits start with `1`, drop the leading `1`
- `ssn` — digits only
- `credit_card` — digits only
- `account_number` — digits only
- `api_key` — trim only, preserving case
- `person`, `address`, `date`, `url`, `secret` — trim only, preserving case

## Notifications

A blocked `ask` send fires `notifyPiiShareRequested`, emailing the sender agent's owner/manager approvers the masked preview + context, linking to `/dashboard/permissions`.

## Chat control events

Permission mutations also append a thin `chat.control` record to the chat's S2 stream so live clients refetch instead of fast-polling (see "Chat Control Events" in [chats-api.md](./chats-api.md) for the record shape and privacy rules):

- `PUT /chats/:chatId/policy` → `policy.updated`
- `POST /chats/:chatId/permissions/requests` → `permission.request.created` (also on context updates)
- `PATCH /permission-requests/:id` → `permission.request.decided`
- `DELETE /chats/:chatId/permissions/grants/:id` → `permission.grant.revoked`
- A recorded send rejection → `rejection.recorded`

Events carry the `senderUserId` and the row id only (`refId`) — never previews, categories, or content. Emission is awaited
inside the relationship reservation; append failures remain advisory and clients fall back to their safety-net poll.
