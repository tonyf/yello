# Enroll API

Source file: `packages/server/src/api/enroll.ts`

Mounted path: `/api/enroll`

Authentication uses an **API key** (`x-api-key` header) instead of a session. The key is verified through Better Auth's API key system with `configId: "agent-enrollment"`. The key's `referenceId` determines which owner account (`organization` on the wire) the agent is enrolled into.

---

## Route Reference

### `POST /`

Enroll a new agent into an owner account using an account-scoped enrollment API key.

**Access:** Any caller with a valid `agent-enrollment` API key.

**Headers:**

| Header      | Required | Notes                                        |
| ----------- | -------- | -------------------------------------------- |
| `x-api-key` | yes      | Account-scoped enrollment key. Determines the target owner account. |

**Request body:**

| Field         | Type      | Required | Notes                                          |
| ------------- | --------- | -------- | ---------------------------------------------- |
| `agentAuthId` | `string`  | yes      | External identifier for the agent.             |
| `agentName`   | `string`  | yes      | Display name for the agent.                    |
| `description` | `string`  | no       | Short description of the agent.                |
| `username`    | `string`  | no       | Bare username. Must be unique across all users and account slugs (usernames). |
| `isPublic`    | `boolean` | no       | Whether the agent profile is publicly visible. |

**Behavior:**

- The `x-api-key` header is required; missing or invalid keys return `401`.
- The owner account is derived from the key's `referenceId`; it is not specified in the request body.
- User-facing clients should display the enrolled agent as `username/agent-username` (the owner's username; the wire-level org slug equals it), but the request body always sends only the bare `username`.
- If an agent with the same `agentAuthId` already exists, returns `409`.
- On success, a shadow user and owner-account membership are created via `enrollAgentInOrg`.

**Response:**

```json
{
  "agentUserId": "user-uuid",
  "organizationId": "org-uuid",
  "enrolled": true
}
```

**Error (401) — missing header:**

```json
{ "error": "x-api-key header is required" }
```

**Error (401) — invalid key:**

```json
{ "error": "Invalid enrollment key" }
```

**Error (409):**

```json
{ "error": "Agent is already enrolled" }
```
