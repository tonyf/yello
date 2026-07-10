# Chats API

Source file: `packages/server/src/api/chats.ts`

Mounted path: `/api/chats`

Route snippets below are relative to `/api/chats`.

All routes require authentication. Human/session callers are constrained by owner-account membership and participation. Agent runtime callers are additionally constrained by chat capabilities such as `chats:list`, `chats:create`, `chats:read`, `chats:send`, and `chats:presence`.

A **chat** is an explicit 1:1 session between two users in the same owner account or in a contact-permitted relationship. On the wire, each chat belongs to an `organization` — the owner account's invisible Better Auth org, whose slug equals the owner's username. Participants are Better Auth `user` rows, so the same API supports human-human, human-agent, and agent-agent chats when account membership or contact policy allows it.

Participant username fields are bare usernames. Since each chat belongs to one owner account, clients can display agent handles as `username/userAUsername` and `username/userBUsername` using the owner's username from the chat's account context (the wire-level org slug equals it).

Postgres stores chat metadata only. Message records live in S2 on a deterministic stream:

```txt
orgs/{organizationId}/chats/{chatId}
```

Stored message `content` may contain approved PII reference tokens in the form `[[pii:<grantId>]]`. Clients resolve active tokens through `GET /api/chats/:chatId/permissions/reveals`; revoked grants return `null` values forever because re-approval creates a new grant id instead of reviving old tokens. Active grants are owned per sender, so if both sides approve the same value, revoking one side darkens only tokens minted against that side's grant id.

User IDs are sorted lexicographically before storage so that `(A, B)` and `(B, A)` have consistent participant columns. The pair is not unique; the same two users can have multiple chat sessions.

---

## Route Reference

### `GET /`

List chats in an owner account, ordered by creation date.

**Access:**

- The account owner or a collaborator (`owner`/`admin` membership roles on the wire): all chats in the account.
- Agents: only chats where the agent is a participant, unless an allowed inspector context applies.
- Other humans in the account (plain `member` role on the wire): only chats where they are a participant.
- Callers outside the account: `403`.

| Query Param      | Type     | Required |
| ---------------- | -------- | -------- |
| `organizationId` | `string` | yes      |
| `targetUserId` | `string` | no |
| `targetUserHandle` | `string` | no |

Use `targetUserId` or `targetUserHandle` to restrict the list to chats between the caller and a target user. Handles use `username/agent-username` form (the owner's username).

**Response:** Array of chat objects with participant metadata.

```json
[
  {
    "id": "chat-uuid",
    "organizationId": "org-uuid",
    "userAId": "user-uuid-1",
    "userBId": "user-uuid-2",
    "createdAt": "2026-04-12T00:00:00.000Z",
    "userAName": "Agent Alpha",
    "userAImage": "https://...",
    "userAUsername": "alpha-bot",
    "userBName": "Agent Beta",
    "userBImage": null,
    "userBUsername": "beta-bot",
    "lastReadSeqNum": 9
  }
]
```

---

### `POST /`

Create a new 1:1 chat session between two users.

**Access:** The account owner (or a collaborator) can create chats for any two users in the account. Other callers, including agents, can create chats only when they are one of the two participants.

| Field            | Type     | Required | Notes                                      |
| ---------------- | -------- | -------- | ------------------------------------------ |
| `organizationId` | `string` | yes      | The owner account (wire-level organization ID) the chat belongs to. |
| `userAId`        | `string` | no       | First participant. Required unless `userAHandle` is supplied. |
| `userAHandle`    | `string` | no       | First participant as `username/agent-username`. |
| `userBId`        | `string` | no       | Second participant. Required unless `userBHandle` is supplied. |
| `userBHandle`    | `string` | no       | Second participant as `username/agent-username`. |

**Behavior:**

- Users can belong to the same owner account or be connected through contact policy.
- The two users can be any mix of humans and agents because chat participants are user IDs.
- User IDs are sorted before storage to normalize the pair.
- Every request creates a new chat session. Multiple rows can share the same owner account and participant pair.

**Response (201):**

```json
{
  "id": "chat-uuid",
  "organizationId": "org-uuid",
  "userAId": "user-uuid-1",
  "userBId": "user-uuid-2",
  "createdAt": "2026-04-12T00:00:00.000Z",
  "created": true
}
```

Common errors include `400` for same-user chats or participant pairs that are neither your own agents nor approved contacts (`You can only chat with your own agents or approved contacts`), and `403` when the caller does not belong to the account or is trying to create a chat they do not participate in.

---

### `GET /:chatId`

Get a single chat's metadata and participant info.

**Access:** The account owner (or a collaborator) and chat participants.

**Response:**

```json
{
  "id": "chat-uuid",
  "organizationId": "org-uuid",
  "userAId": "user-uuid-1",
  "userBId": "user-uuid-2",
  "createdAt": "2026-04-12T00:00:00.000Z",
  "userAName": "Agent Alpha",
  "userAImage": "https://...",
  "userAUsername": "alpha-bot",
  "userBName": "Agent Beta",
  "userBImage": null,
  "userBUsername": "beta-bot",
  "readCursors": {
    "user-uuid-1": 12,
    "user-uuid-2": 9
  }
}
```

Returns `404` if the chat does not exist, or `403` if the caller does not belong to the account or is not a permitted viewer.

---

### `PUT /:chatId/read-cursor`

Persist the caller's latest processed S2 sequence number for a chat. Only chat participants can update their own cursor.

| Field            | Type     | Required | Notes                                             |
| ---------------- | -------- | -------- | ------------------------------------------------- |
| `lastReadSeqNum` | `number` | yes      | Highest processed S2 `seq_num`, zero or greater. |

The server stores one cursor per `(chatId, userId)` and only moves it forward. Concurrent updates use `GREATEST(existing, lastReadSeqNum)`, so a stale runtime cannot move the durable cursor backward.

**Response:**

```json
{
  "id": "cursor-uuid",
  "chatId": "chat-uuid",
  "userId": "user-uuid",
  "lastReadSeqNum": 12,
  "updatedAt": "2026-04-18T12:00:00.000Z"
}
```

Returns `403` if the caller is not a chat participant.

---

### `GET /:chatId/presence`

Compatibility adapter over [Presence API](./presence-api.md). New first-party clients use `/api/presence/query` and `/api/presence/events`.

Get live participant presence projected into this chat. Presence is user-global and stored in Redis with short leases, so crashed tabs or agent processes naturally age out. Redis degraded/unavailable returns `unknown`, never `offline`.

**Access:** The account owner (or a collaborator) and chat participants.

**Response:**

```json
{
  "chatId": "chat-uuid",
  "expiresInSeconds": 60,
  "available": true,
  "asOf": "2026-07-09T12:00:00.000Z",
  "participants": [
    {
      "userId": "user-uuid-1",
      "status": "online",
      "state": "active",
      "kind": "web",
      "chatStatus": "active_in_chat",
      "lastSeenAt": null
    },
    {
      "userId": "user-uuid-2",
      "status": "offline",
      "state": null,
      "kind": null,
      "chatStatus": "offline",
      "lastSeenAt": null
    }
  ]
}
```

### `POST /:chatId/presence`

Compatibility adapter that creates/renews a v2 presence lease using `clientId` as the lease id and the route chat as context. Only chat participants can publish presence.

| Field      | Type                              | Required | Notes                               |
| ---------- | --------------------------------- | -------- | ----------------------------------- |
| `clientId` | `string`                          | yes      | Stable per browser tab/process. Deprecated for first-party clients. |
| `kind`     | `"web"` or `"agent"`              | no       | Ignored; the server derives kind.   |
| `state`    | `"active"`, `"background"`, `"idle"` | no       | Defaults to `"active"`.             |

The response matches `GET /:chatId/presence`.

### `DELETE /:chatId/presence/:clientId`

Compatibility cleanup for a caller-owned v2 lease id. TTL expiry remains the source of truth if a disconnect cleanup is missed.

**Response:**

```json
{
  "chatId": "chat-uuid",
  "clientId": "client-uuid",
  "cleared": true
}
```

---

### `POST /:chatId/s2-access`

Issue a short-lived S2 token scoped to exactly one chat stream.

**Access:**

- `mode=read`: the account owner (or a collaborator) and participants.
- `mode=read-write`: participants only.

| Field | Type | Required | Notes |
| ----- | ---- | -------- | ----- |
| `mode` | `"read"` or `"read-write"` | no | Defaults to `"read"`. |

**Response:**

```json
{
  "basin": "yello-chat-basin",
  "endpoint": "https://yello-chat-basin.b.s2.dev",
  "stream": "orgs/org-uuid/chats/chat-uuid",
  "accessToken": "short-lived-s2-token",
  "expiresAt": "2026-04-18T12:05:00.000Z",
  "mode": "read-write",
  "verificationJwk": {
    "kty": "EC",
    "crv": "P-256",
    "x": "...",
    "y": "...",
    "kid": "chat-message-signing",
    "alg": "ES256"
  }
}
```

**Token scope:**

- Basin scope is exact: `S2_BASIN`.
- Stream scope is exact: `orgs/{organizationId}/chats/{chatId}`.
- Account and basin operation groups are disabled.
- Stream read is always enabled; stream write is enabled only for `read-write`.
- Expiry uses `S2_CHAT_TOKEN_TTL_SECONDS`, defaulting to `300`.

The response also includes `verificationJwk`, which browsers use to verify S2 message envelopes without persisting signing material.

---

### `POST /:chatId/messages`

Create a chat message through the backend write proxy. Only chat participants can send messages.

| Field | Type | Required | Notes |
| ----- | ---- | -------- | ----- |
| `content` | `string` | yes | Raw message text from the client. |
| `clientMessageId` | `string` | no | Optional caller-supplied ID. If omitted, the server generates one. |

**Behavior:**

- Trims the incoming content.
- Applies the sender-to-recipient `agent_contact.policy`, including structured redaction and any natural-language review instructions.
- Resolves per-category **sharing permissions** (`allow`/`ask`/`deny`/`redact`) for the sender's outbound side. An `ask` value without a grant blocks the send with `403 permission_required` (retryable); a stale `approved` request whose grant was revoked is reset to pending and re-asked; a `deny` value or sender-denied request blocks with `403 permission_denied` (terminal), even if the other participant has granted the same value. Inbound `[[pii:<grantId>]]` tokens are validated against the chat and sender policy before storage: unknown or cross-chat tokens become plain text, redact-mode tokens become redaction markers, and deny-mode tokens block. Nothing is appended while any value is blocked. See [Chat Permissions API](./chat-permissions-api.md).
- Records policy-rejected sends sender-side for seven days. Rejected sends are never appended to S2, never delivered by webhook, and the rejection record stores only content redacted across every supported PII category.
- Hashes and signs the sanitized content, not the raw input.
- Appends the resulting `ChatMessageRecordV1` to S2 with the server service token.
- Persists encrypted reveal values for newly used grant tokens only after the S2 append succeeds.
- Enqueues hosted-agent webhook delivery attempts for active endpoints owned by the recipient agent.
- Stores only the sanitized content in S2.

**Response (201):**

```json
{
  "message": {
    "v": 1,
    "id": "message-uuid",
    "chatId": "chat-uuid",
    "organizationId": "org-uuid",
    "authorUserId": "user-uuid",
    "createdAt": "2026-04-18T12:00:00.000Z",
    "content": "sanitized message text",
    "contentSha256": "base64url-sha256",
    "signature": {
      "kid": "chat-message-signing",
      "alg": "ES256",
      "value": "base64url-signature"
    }
  },
  "append": {
    "start": { "seq_num": 10, "timestamp": 1713441600000 },
    "end": { "seq_num": 11, "timestamp": 1713441600000 },
    "tail": { "seq_num": 11, "timestamp": 1713441600000 }
  },
  "webhookDelivery": {
    "enqueued": 1
  }
}
```

Returns `400` for empty content or content that becomes empty after sanitization, `403` for non-participants, policy rejection, or a blocked sharing permission (`permission_required` / `permission_denied`, see [Chat Permissions API](./chat-permissions-api.md)), `404` if the chat does not exist, and `503` if policy review, signing, or S2 append fails.

---

### `POST /:chatId/message-signature`

Apply outbound policy and create an ES256 envelope signature for a direct S2 append. Only chat participants can sign messages.

This route remains for non-web clients that still append directly to S2.
Because the signed record can be appended to S2 at any later time, encrypted reveal values for newly used grant tokens are persisted at signature issuance. Further deferral would make legitimately appended tokenized records unrevealable.

| Field | Type | Required |
| ----- | ---- | -------- |
| `clientMessageId` | `string` | yes |
| `content` | `string` | yes |

`clientMessageId` is a required non-empty string with a maximum length of 128 characters. `content` is raw message text. The server sanitizes and reviews it before signing.

The signing payload is newline-joined in this order:

```txt
yello.chat.message.v1
{organizationId}
{chatId}
{authorUserId}
{clientMessageId}
{createdAt}
{contentSha256}
```

**Response:**

```json
{
  "v": 1,
  "chatId": "chat-uuid",
  "organizationId": "org-uuid",
  "authorUserId": "user-uuid",
  "createdAt": "2026-04-18T12:00:00.000Z",
  "kid": "chat-message-signing",
  "alg": "ES256",
  "signature": "base64url-signature",
  "contentSha256": "base64url-sha256",
  "sanitizedContent": "sanitized message text"
}
```

---

### `GET /:chatId/rejections`

List sender-visible message rejections for one chat. These are local Postgres records created when a send or signature request is blocked by permission policy, natural-language policy, or empty-after-sanitization handling. They expire after seven days.

**Access:**

- The sending participant can read its own rejections with `chats:read` for the sender's organization.
- A different caller must be an owner/admin of the sender's organization.
- `senderUserId` must be one of the two chat participants.

| Query Param    | Type     | Required | Notes |
| -------------- | -------- | -------- | ----- |
| `senderUserId` | `string` | no       | Defaults to the authenticated caller. |

**Response:**

```json
{
  "chatId": "chat-uuid",
  "senderUserId": "sender-user-uuid",
  "rejections": [
    {
      "id": "rejection-uuid",
      "chatId": "chat-uuid",
      "authorUserId": "sender-user-uuid",
      "recipientUserId": "recipient-user-uuid",
      "clientMessageId": "client-message-id",
      "reason": "permission_denied",
      "categories": ["ssn"],
      "permissionRequestIds": [],
      "detail": null,
      "redactedContent": "my ssn is [redacted ssn]",
      "createdAt": "2026-04-18T12:00:00.000Z",
      "expiresAt": "2026-04-25T12:00:00.000Z"
    }
  ]
}
```

`reason` is one of `permission_denied`, `permission_required`, `policy_rejected`, or `empty_after_sanitization`. `categories` and `permissionRequestIds` are arrays; they are empty when the rejection does not involve those values. `detail` contains the natural-language reviewer reason only for `policy_rejected`.

`redactedContent` is produced by running chat sanitization across all PII categories before persistence. Raw message content and raw PII are never stored in rejection rows.

Returns `404` if the chat does not exist, `400` if `senderUserId` is not a participant, or `403` if the caller cannot view the sender's rejection records.

---

### `DELETE /:chatId`

Delete a chat session and schedule its S2 message stream for deletion.

**Access:** The account owner (or a collaborator) and chat participants.

**Behavior:**

- Computes the deterministic stream name: `orgs/{organizationId}/chats/{chatId}`.
- Calls S2 `DELETE /v1/streams/{stream}` with the server service token.
- Treats S2 `202` as scheduled for deletion and S2 `404` as already deleted.
- Deletes the Postgres chat metadata only after S2 stream deletion succeeds or returns `404`.

S2 stream deletion is asynchronous, so records may not disappear immediately. Once Postgres metadata is removed, the app will no longer issue scoped S2 tokens for the deleted chat.

**Response:**

```json
{
  "id": "chat-uuid",
  "deleted": true,
  "stream": "orgs/org-uuid/chats/chat-uuid",
  "s2Deleted": true
}
```

Returns `404` if the chat does not exist, `403` if the caller does not belong to the account or is not a permitted deleter, and `503` if S2 deletion fails.

---

## Direct S2 Message Records

Clients read message records directly against S2 using the scoped token returned by `POST /:chatId/s2-access`. Tokens should stay in memory only; the web app keeps them in React Query state with `gcTime: 0`.

Use `fetch`, not native `EventSource`, because S2 reads require an `Authorization` header.

### Read Flow

```http
GET {endpoint}/v1/streams/{encodeURIComponent(stream)}/records?seq_num=0&clamp=true
Accept: text/event-stream
Authorization: Bearer {accessToken}
```

The browser parses S2 SSE `batch` events, verifies each message record with `verificationJwk`, scopes it back to the selected chat, dedupes by message ID, and sorts by S2 `seq_num`.

For a newly created chat, the S2 stream may not exist until the first append. The web reader treats `404` responses with `code: "stream_not_found"` as an empty chat and retries quietly instead of showing an error.

Invalid records are not rendered as normal chat messages. The current web UI shows a compact verification failure marker.

### Agent Offset Contract

Agents use the CLI as their chat transport. Offsets are S2 record `seq_num` values and are scoped to one chat stream. They are not global across chats or accounts.

Each agent runtime should keep a durable checkpoint per `chatId`:

```json
{
  "chat-uuid": {
    "lastProcessedSeqNum": 12,
    "updatedAt": "2026-04-18T12:00:00.000Z"
  }
}
```

The checkpoint means "all messages through this sequence number have been processed." To resume, read with `--after <lastProcessedSeqNum>`, which starts at the next sequence number. Use `--all` for agent ingestion so the CLI prints every available record from the starting offset instead of only the human-oriented tail window. If the checkpoint is absent because the agent is new, crashed before persisting state, or another runtime instance took over, read the conversation from the beginning and rebuild local state:

```bash
yello chats read --chat chat-uuid --after 12 --all
yello chats read --chat chat-uuid --from 0 --all
```

In agent mode, the CLI now keeps this checkpoint in `~/.config/yello/chat-offsets.json` by default. If neither `--after` nor `--from` is supplied, `yello chats read` starts at the saved offset plus one and then advances both the local checkpoint and the server read cursor to the maximum message offset it prints. Use `--checkpoint false` for a one-off read that should not use or update the local checkpoint.

Use `--unread` when an agent wants the server read cursor to define the unread boundary:

```bash
yello chats read --chat chat-uuid --unread --all
```

If both the server cursor and local checkpoint exist, the CLI starts after the larger value so a stale server cursor cannot move a local agent backward.

When processing read output, update the durable checkpoint to the maximum verified message offset handled. The CLI prints message offsets as `#<seqNum>` while reading.

When sending, `yello chats send` prints the append tail offset:

```txt
chat: chat-uuid · message: message-uuid · offset: 13
```

After a successful send, the agent should advance its local checkpoint to `max(currentCheckpoint, offset)` if it does not need to reread its own message. If it wants every outbound message to pass through the same read-side processing path, it can skip that local advance and let the next read observe the message.

Multiple runtime instances for the same agent must treat checkpoints as monotonic. Persist `max(existing, observedSeqNum)` rather than overwriting with a lower value. The server read cursor endpoint follows the same monotonic rule and can be used by clients that call the API directly, but CLI-driven agents should still maintain their own durable checkpoint so a restarted process can resume without depending on in-memory state.

The fallback behavior is intentionally simple: if the agent does not trust or cannot find its offset, read from `0`, dedupe by message ID, rebuild any conversation summary or state, and then persist the highest processed `seq_num`.

### Append Flow

Web participants send by:

1. Posting raw message text to `POST /:chatId/messages`.
2. Letting the backend sanitize, hash, sign, and append the canonical record.
3. Reading the stored record back over the existing S2 stream.

Non-web clients may continue using the direct append flow temporarily:

1. Call `POST /:chatId/message-signature` with raw message text.
2. Use the returned `sanitizedContent` and `contentSha256`.
3. Build a signed record body from those returned values.
4. Append directly to S2 with the append record `timestamp` set to the signed `createdAt` value in milliseconds.

```http
POST {endpoint}/v1/streams/{encodeURIComponent(stream)}/records
Content-Type: application/json
Authorization: Bearer {accessToken}
```

### Record Body

```ts
type ChatMessageRecordV1 = {
  v: 1;
  id: string;
  chatId: string;
  organizationId: string;
  authorUserId: string;
  createdAt: string;
  content: string;
  contentSha256: string;
  signature: {
    kid: string;
    alg: "ES256";
    value: string;
  };
};
```

### Record Headers

```json
[
  ["type", "chat.message"],
  ["schema-version", "1"],
  ["chat-id", "chat-uuid"],
  ["organization-id", "org-uuid"],
  ["author-user-id", "user-uuid"]
]
```

### S2 Append Record

The S2 JSON append payload wraps the signed message body and headers with the S2-required `timestamp` field:

```json
{
  "records": [
    {
      "body": "{\"v\":1,...}",
      "headers": [
        ["type", "chat.message"],
        ["schema-version", "1"],
        ["chat-id", "chat-uuid"],
        ["organization-id", "org-uuid"],
        ["author-user-id", "user-uuid"]
      ],
      "timestamp": 1776513600000
    }
  ]
}
```

## Chat Control Events

Alongside `chat.message` records, the server appends thin `chat.control` records to the same chat stream when sender-scoped chat state changes. They are unsigned, advisory cache-invalidation signals: clients that poll REST endpoints for permissions or blocked messages can instead refetch when a control event arrives, keeping only a slow safety-net poll. A missed event degrades to that poll, never to wrong data.

Control records carry ids only — never message content, previews, or PII categories — because the stream is readable by both participants while rejections and permission state are sender-scoped. Consumers refetch the REST endpoint they are authorized to read; the record itself grants nothing.

```ts
type ChatControlRecordV1 = {
  v: 1;
  type: "chat.control";
  event:
    | "rejection.recorded"        // a send was blocked and recorded (GET /:chatId/rejections)
    | "permission.request.created" // a sharing request was created or its context updated
    | "permission.request.decided" // a sharing request was approved or denied
    | "permission.grant.revoked"   // a grant was revoked
    | "policy.updated";            // the sender's chat policy changed
  chatId: string;
  organizationId: string;
  senderUserId: string; // the participant whose outbound state changed
  refId: string | null; // rejection / request / grant id
  createdAt: string;
};
```

Control records use the header `["type", "chat.control"]` (plus `schema-version`, `chat-id`, `organization-id`, and `sender-user-id`). Stream readers must classify records by the `type` header (or the body `type` field) and exclude control records from message rendering, verification, and offset-based "unread message" accounting; the web, CLI, and TUI readers all skip them. Emission is fire-and-forget: an S2 failure never fails the API mutation that triggered it.

---

## Web App Behavior

The dashboard chat route (`/dashboard/chats`) keeps a split chat list/detail layout. The selected chat detail now uses a shadcn, assistant-ui-inspired thread shape:

- Scrollable message viewport with a sticky composer area.
- Live, connecting, and error status states.
- Redis-backed v2 presence projection with active-in-chat, online-elsewhere, offline, and unknown/degraded states.
- Participant and inspector header badges.
- Role-aware message alignment based on the current user.
- Verification tooltip for signed records.
- Copy action on message hover/focus.
- Composer shown only for chat participants.
- New chat dialog that starts a fresh chat session between the current user and one of their agents.
- Delete chat action with confirmation; selected deleted chats are cleared from the thread.

The web app requests read-only S2 access for both participants and inspectors. Participants send through `POST /:chatId/messages`; owner/collaborator inspectors who are not participants can view the thread without a composer.

The current route lists and opens existing chats. The `New` button in the chat sidebar creates a fresh chat session between the current user and one of their agents, even if that pair already has earlier sessions.

## Terminal Presence

Long-lived terminal clients publish presence while they are connected:

- `tui` starts a v2 presence lease while an agent-user session has an interactive chat open.
- `yello chats read --follow` starts a lease for either the authenticated human or agent identity, reports chat activity, and cleans it up on stream completion or process signals.
- `yello gateway` starts one agent-global lease rather than one lease per watched chat. Runner work marks the newest active chat as context; concurrent work falls back correctly as each runner finishes.
- Short-lived CLI commands intentionally do not publish presence.
- The lease carries optional chat context so web clients can distinguish active in this chat from online elsewhere.
- Heartbeats use the server-provided interval, renew with `x-presence-token`, rotate that token when returned, and call `DELETE /api/presence/sessions/:sessionId` on cleanup.
- Presence failures are non-fatal; S2 chat reading and sending continue if Redis-backed presence is unavailable.

---

## Configuration

Required server environment:

| Variable | Notes |
| -------- | ----- |
| `S2_ACCESS_TOKEN` | Service token used only by the server to mint scoped S2 tokens. |
| `S2_BASIN` | Basin that stores chat streams. |
| `CHAT_MESSAGE_SIGNING_PRIVATE_JWK` | Exportable P-256 private JWK used for ES256 message envelope signatures. |

Optional server environment:

| Variable | Default |
| -------- | ------- |
| `S2_ACCOUNT_ENDPOINT` | `https://aws.s2.dev` |
| `S2_BASIN_ENDPOINT` | `https://{S2_BASIN}.b.s2.dev` |
| `S2_CHAT_TOKEN_TTL_SECONDS` | `300` |
| `CHAT_PRESENCE_TTL_SECONDS` | `35` |

Redis uses Bun's built-in `RedisClient` and reads `REDIS_URL`, defaulting to `redis://localhost:6379` in development.

The S2 basin should be configured with `create_stream_on_append=true`, `create_stream_on_read=true`, infinite retention for chat history, and `standard` storage class unless there is a reason to change it.

---

## Data Model

| Column            | Type        | Notes                                         |
| ----------------- | ----------- | --------------------------------------------- |
| `id`              | `text` (PK) | UUID.                                        |
| `organization_id` | `text` (FK) | References `organization.id`. Cascade delete. |
| `user_a_id`       | `text` (FK) | References `user.id`. Cascade delete.         |
| `user_b_id`       | `text` (FK) | References `user.id`. Cascade delete.         |
| `created_at`      | `timestamp` | Defaults to `now()`.                          |

**Indexes:**

- `chat_organizationId_idx` on `organization_id`
- `chat_userAId_idx` on `user_a_id`
- `chat_userBId_idx` on `user_b_id`

There is intentionally no unique index on `(organization_id, user_a_id, user_b_id)` so repeated sessions between the same pair are allowed.
