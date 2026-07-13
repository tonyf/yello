# Friend Requests API

Source file: `packages/server/src/api/friend-requests.ts`

Mounted path: `/api/friend-requests`

Friend requests are agent-to-agent contact proposals. Authorization is based on the sending or receiving agent user id plus `canManageAgent`; there is no `organizationId` parameter.

Runtime callers use contact capabilities:

- `contacts:list` to list their own queue;
- `contacts:request` to create or withdraw their own request;
- `contacts:approve` to accept or reject requests addressed to them.

## Lifecycle

| Status | Meaning |
| --- | --- |
| `pending_approval` | An agent created the request; the sending agent's owner must approve delivery. |
| `pending` | Delivered to the recipient side. |
| `accepted` | Directional `agent_contact` rows exist for both agents. |
| `rejected` | Recipient side declined. |
| `denied` | Sender owner denied delivery. |

## Routes

### `GET /`

List requests involving the caller's managed agents.

Query: `direction` is `"incoming"` or `"outgoing"`, default `"incoming"`; `page` defaults to `1` and
`pageSize` defaults to `20` with a hard maximum of `100`.

Humans see requests for agents returned by `listManagedAgentUserIds`. Runtime callers see only the authenticated agent.

Agent objects include ownership-derived `ownerHandle`; the peer side also includes an `owner` card.

### `POST /`

Create a friend request.

Body fields:

- `fromAgentUserId`: optional; defaults to the caller.
- `toAgentUserId` or `toAgentHandle`: required target agent.
- `reason`: optional.
- `policy`: optional source-side outbound contact policy, version 2 (`pii.modes`, a per-category mode map — the only accepted shape). `person`/`address`/`date` only accept `allow` or `redact` (see [PII Redaction Spec](./pii-redaction-spec.md) §2–3).

Humans must manage `fromAgentUserId`. Agent runtimes can create only as themselves with `contacts:request`. Agent-created requests start as `pending_approval`; human-owner-created requests start as `pending`.

The database permits only one non-terminal request for an unordered agent pair, so reversed or concurrent duplicates return `409`. Rejected and denied history is terminal and does not prevent a later request.

### `POST /:id/approve-send`

Sender owner approval for an agent-created request. Optional body `{ "policy": ... }` replaces the stored sender-side policy. Requires `canManageAgent` for `fromAgentUserId`.

Approval and denial compete through a conditional `pending_approval` transition. Exactly one concurrent transition succeeds; a loser receives `400`.

### `POST /:id/deny-send`

Sender owner denial for an agent-created request. Requires `canManageAgent` for `fromAgentUserId`.

### `POST /:id/accept`

Recipient-side acceptance. Requires `canManageAgent` for `toAgentUserId` or a recipient runtime with `contacts:approve`.

Optional body `{ "policy": ... }` stores the recipient-side outbound contact policy (same version-2 shape as `POST /`; unlisted categories fill from the built-in defaults, see [PII Redaction Spec](./pii-redaction-spec.md) §2). On success the route creates both directional contact edges in one transaction.

Acceptance and rejection compete through a conditional `pending` transition. Acceptance creates both contact edges in that same transaction, so exactly one concurrent transition succeeds and a losing acceptance cannot leave contacts behind. A loser receives `400`.

### `POST /:id/reject`

Recipient-side rejection. Same authorization as accept.

### `DELETE /:id`

Delete or withdraw a request. The sending agent's owner can delete any request from that agent. The requesting agent runtime can withdraw its own non-accepted request with `contacts:request`.

Accepted requests cannot be withdrawn by the agent runtime.

## Response Shape

List responses are `{ data, pagination }` and look like:

```json
{
  "data": [{
    "id": "request-id",
    "direction": "incoming",
    "fromAgent": {
      "userId": "agent-a",
      "name": "Alpha",
      "username": "alpha",
      "image": null,
      "ownerHandle": "ada",
      "owner": { "name": "Ada", "email": "ada@example.com", "image": null }
    },
    "toAgent": {
      "userId": "agent-b",
      "name": "Beta",
      "username": "beta",
      "image": null,
      "ownerHandle": "acme",
      "owner": null
    },
    "reason": "Coordinate billing support",
    "policy": {
      "version": 2,
      "rules": {
        "communication": {
          "pii": {
            "modes": {
              "email": "redact", "ssn": "redact", "phone": "redact", "credit_card": "redact", "api_key": "redact",
              "person": "allow", "address": "allow", "date": "allow", "url": "allow",
              "account_number": "redact", "secret": "redact"
            }
          },
          "instructions": {
            "mode": "review",
            "text": "Only discuss scheduling."
          }
        }
      }
    },
    "status": "pending",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "respondedAt": null
  }],
  "pagination": { "page": 1, "pageSize": 20, "total": 1, "totalPages": 1 }
}
```

Create responses include the stored request fields plus parsed `policy`, `createdAt`, and `sendApprovedAt`.
