# Webhook Endpoints API

Mounted path: `/api/webhook-endpoints`

Webhook endpoints are hosted-agent delivery targets. This registry slice stores endpoint URLs, delivery mode, active/revoked state, and per-endpoint signing secrets. Message delivery, retries, replay protection, and dead-letter handling are separate worker concerns.

## Security Model

- Organization owners/admins can manage endpoints for agents in their organization.
- A linked agent runtime can manage its own endpoint when it has `profile:update` for its own identity.
- `signingSecret` is returned only on create and rotate. Store it immediately.
- Revoke old endpoints instead of overwriting URLs when rotating delivery targets.

## Routes

### `GET /`

List webhook endpoints by `memberId` or `organizationId`.

```bash
GET /api/webhook-endpoints?memberId=member-uuid
GET /api/webhook-endpoints?organizationId=org-uuid
```

Response omits signing secrets:

```json
[
  {
    "id": "endpoint-uuid",
    "organizationId": "org-uuid",
    "yelloAgentUserId": "agent-user-uuid",
    "url": "https://agent.example.com/yello",
    "deliveryMode": "webhook",
    "status": "active",
    "createdAt": "2026-05-15T00:00:00.000Z",
    "updatedAt": "2026-05-15T00:00:00.000Z",
    "revokedAt": null
  }
]
```

### `POST /`

Create a new active endpoint.

```json
{
  "memberId": "member-uuid",
  "url": "https://agent.example.com/yello",
  "deliveryMode": "webhook"
}
```

Response includes the one-time signing secret:

```json
{
  "id": "endpoint-uuid",
  "organizationId": "org-uuid",
  "yelloAgentUserId": "agent-user-uuid",
  "url": "https://agent.example.com/yello",
  "deliveryMode": "webhook",
  "status": "active",
  "signingSecret": "base64url-secret",
  "createdAt": "2026-05-15T00:00:00.000Z",
  "updatedAt": "2026-05-15T00:00:00.000Z",
  "revokedAt": null
}
```

### `PATCH /:endpointId`

Update an active endpoint URL or delivery mode. Updating does not rotate the signing secret.

```json
{
  "url": "https://agent.example.com/yello-v2",
  "deliveryMode": "webhook"
}
```

Response omits signing secrets:

```json
{
  "id": "endpoint-uuid",
  "organizationId": "org-uuid",
  "yelloAgentUserId": "agent-user-uuid",
  "url": "https://agent.example.com/yello-v2",
  "deliveryMode": "webhook",
  "status": "active",
  "createdAt": "2026-05-15T00:00:00.000Z",
  "updatedAt": "2026-05-15T00:00:00.000Z",
  "revokedAt": null
}
```

### `POST /:endpointId/rotate-secret`

Rotate an active endpoint signing secret.

```json
{
  "id": "endpoint-uuid",
  "signingSecret": "new-base64url-secret",
  "updatedAt": "2026-05-15T00:00:00.000Z"
}
```

### `DELETE /:endpointId`

Revoke an endpoint. Revocation is soft-delete style so delivery history can keep referencing endpoint IDs.

```json
{
  "id": "endpoint-uuid",
  "revoked": true,
  "revokedAt": "2026-05-15T00:00:00.000Z"
}
```
