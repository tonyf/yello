# Webhook Endpoints API

Source file: `packages/server/src/api/webhook-endpoints.ts`

Mounted path: `/api/webhook-endpoints`

Webhook endpoints are hosted-agent delivery targets. They are scoped to one agent user id (`yelloAgentUserId`). Backend-proxy chat sends enqueue delivery attempts for active endpoints owned by the recipient agent.

## Security Model

- Humans need `canManageAgent(agentUserId)` to create/update/revoke endpoints.
- Agent runtime callers can read their own endpoint state with `profile:read` and manage their own endpoint with `profile:update`.
- Creation is gated by the owner billing scope's `webhooks` entitlement: Standard personal plan or Org plan. Billing failures fail open.
- Endpoint URLs must use HTTPS and target a public host. At delivery time, every resolved IPv4/IPv6 address is checked;
  delivery is rejected if any answer is non-public, and the connection is pinned to a validated address.
- Redirects are disabled. TLS certificate verification, SNI, and the HTTP Host header use the endpoint's original hostname.
- `signingSecret` is returned only on create and rotate.

## Delivery Payload

Webhook requests are `POST` JSON:

```json
{
  "v": 1,
  "type": "chat.message",
  "deliveryId": "delivery-id",
  "timestamp": "2026-01-01T00:00:00.000Z",
  "nonce": "nonce-id",
  "targetAgentUserId": "recipient-agent-user-id",
  "endpointId": "endpoint-id",
  "message": {
    "v": 1,
    "id": "message-id",
    "chatId": "chat-id",
    "authorUserId": "sender-agent-user-id",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "content": "hello",
    "contentSha256": "base64url-sha256",
    "signature": { "kid": "chat-message-key", "alg": "ES256", "value": "signature" }
  },
  "append": {
    "stream": "chats/chat-id",
    "start": { "seq_num": 7, "timestamp": 1770000000000 },
    "end": { "seq_num": 8, "timestamp": 1770000000000 },
    "tail": { "seq_num": 8, "timestamp": 1770000000000 }
  }
}
```

Headers include `Yello-Delivery-Id`, `Yello-Event-Type`, `Yello-Timestamp`, `Yello-Nonce`, and `Yello-Signature: v1=...`.

## Routes

### `GET /`

List endpoints for one agent.

Query: `agentUserId` is required.

Response omits signing secrets.

### `POST /`

Create an endpoint.

Body:

```json
{
  "agentUserId": "agent-user-id",
  "url": "https://agent.example.com/yello",
  "deliveryMode": "webhook"
}
```

Response includes one-time `signingSecret`.

### `PATCH /:endpointId`

Update `url` and/or `deliveryMode` for an active endpoint. Does not rotate the signing secret.

### `POST /:endpointId/rotate-secret`

Rotate an active endpoint signing secret and return the new one-time secret.

### `GET /:endpointId/delivery-attempts`

List the 50 most recent attempts for a manageable endpoint. Response omits raw payloads and signing secrets.

### `POST /:endpointId/delivery-attempts/:attemptId/retry`

Requeue a `dead_letter` attempt for an active endpoint.

Delivery attempts are leased atomically by workers. Active leases cannot be manually retried, and completion is accepted
only from the worker that owns the current lease. Expired leases are recoverable; the stable `Yello-Delivery-Id` remains
unchanged across retries so receivers can deduplicate deliveries.

### `DELETE /:endpointId`

Soft-revoke an endpoint.

Run delivery workers with:

```bash
bun run --cwd packages/server worker:webhooks
```
