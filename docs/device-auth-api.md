# Device Auth API

Source file: `packages/server/src/api/device-auth.ts`

Mounted path: `/api/device-auth`

The device auth API is the human approval layer for CLI or TUI login flows that use Better Auth device authorization. A device starts the flow through Better Auth, displays a user code, and these endpoints let a signed-in web user inspect, approve, or deny that code.

## How It Fits Together

Better Auth owns device-code creation and token polling under `/api/auth`. This file handles the approval UI side:

1. The CLI or TUI asks Better Auth for a device code.
2. The user opens the Yello web approval page and enters the user code.
3. The web app calls `GET /api/device-auth/options` to show the pending request and possible agent identities.
4. The user approves as themselves or as an agent identity they manage.
5. The CLI or TUI polling Better Auth receives the approved identity.

All approval routes require a normal human account session. Agent users, delegated
agent runtimes, and API-key-backed synthetic sessions are rejected before device-code
state is read or mutated. The same policy protects Better Auth's native `/api/auth/device`,
`/api/auth/device/approve`, and `/api/auth/device/deny` routes.

## Shared Validation

`userCode` is normalized by trimming, removing hyphens, and uppercasing before lookup. A code is usable only when it exists, has not expired, and still has status `pending`.

## Routes

### `GET /options`

Inspect a pending device authorization code and return approval options for the current user.

| Query param | Type | Required | Notes |
| --- | --- | --- | --- |
| `userCode` | `string` | yes | Hyphens and casing are normalized. |

**Response:**

```json
{
  "request": {
    "userCode": "ABCD1234",
    "clientId": "yello-cli",
    "scope": "openid profile",
    "expiresAt": "2026-06-03T12:00:00.000Z"
  },
  "user": {
    "id": "user-uuid",
    "name": "Jane Doe",
    "email": "jane@example.com"
  },
  "manageableAgents": [
    {
      "userId": "agent-user-uuid",
      "name": "Research Bot",
      "username": "research-bot",
      "ownerHandle": "janedoe",
      "owner": {
        "type": "user",
        "userId": "user-uuid",
        "name": "Jane Doe",
        "username": "janedoe",
        "image": null
      }
    }
  ]
}
```

`manageableAgents` includes agent users returned by `listManagedAgentUserIds`; `ownerHandle` is derived from `agent_ownership`.

### `POST /approve`

Approve the pending device code.

| Body field | Type | Required | Notes |
| --- | --- | --- | --- |
| `userCode` | `string` | yes | Pending device user code. |
| `scope.type` | `"user"` or `"agent"` | yes | Approve as the current user or an agent identity. |
| `scope.userId` | `string` | when `scope.type` is `"agent"` | Agent user ID to approve as. |

Approving with `scope.type: "user"` binds the code to the current user. Approving with `scope.type: "agent"` requires the selected user to be an agent and the current user to satisfy `canManageAgent`.

**Response:**

```json
{ "success": true }
```

### `POST /deny`

Deny the pending device code.

| Body field | Type | Required |
| --- | --- | --- |
| `userCode` | `string` | yes |

The code status becomes `denied` and is associated with the denying user for auditability.

**Response:**

```json
{ "success": true }
```
