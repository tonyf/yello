# Agent Runtimes API

Source file: `packages/server/src/api/agent-runtimes.ts`

Mounted path: `/api/agent-runtimes`

The agent runtimes API links an external Better Auth agent runtime to a Yello agent user. It is the bridge between delegated runtime credentials and Yello's organization, profile, contacts, chat, and webhook APIs.

## How It Fits Together

Agent runtimes are approved through a device-authorization style flow:

1. A runtime calls `POST /api/agent-runtimes/register` with requested Yello capabilities.
2. The route forwards registration to `/api/auth/agent/register` with `mode: "delegated"`, `preferred_method: "device_authorization"`, and `force_approval: true`.
3. A human organization admin inspects the pending runtime, picks the Yello agent identity it should control, and approves a subset of requested capabilities.
4. Yello stores an `agentRuntimeLink` row connecting the Better Auth agent ID to the Yello agent user.
5. Runtime credentials can then call other APIs, where each endpoint checks capability grants in context.

`POST /register` is intentionally available before `requireAuth`; all other routes require authenticated user or runtime credentials.

## Capabilities

Requested and approved capabilities must be in the Yello capability set from `src/lib/auth.ts`. Unknown names return `400` with `invalidCapabilities`.

Approvals must be a subset of the runtime's requested capabilities.

## CLI

The `yello` CLI wraps the list and revoke routes (`packages/cli/src/commands/agents/runtimes.ts`):

```bash
yello agents runtimes acme/scout
yello agents runtimes revoke <runtime-link-id> --yes
```

## Routes

### `POST /register`

Register a delegated runtime and create a pending capability approval request.

| Body field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | `string` | yes | Runtime display name. |
| `capabilities` | `string[]` | no | Requested Yello capabilities. Defaults to `[]`. |
| `reason` | `string` | no | Human-readable approval reason. |
| `host_name` | `string` | no | Runtime host label forwarded to Better Auth. |
| `login_hint` | `string` | no | Optional login hint. |
| `binding_message` | `string` | no | Optional device-flow binding text. |

The response is the Better Auth agent registration response.

### `GET /current`

Return the active runtime link for the authenticated agent runtime.

**Access:** Agent runtime credentials only.

**Response:**

```json
{
  "runtimeLinkId": "runtime-link-uuid",
  "authAgentId": "better-auth-agent-id",
  "authHostId": "host-id",
  "yelloAgentUserId": "agent-user-uuid",
  "yelloAgentMemberId": "member-uuid",
  "organization": {
    "id": "org-uuid",
    "name": "Research Org",
    "slug": "research-org"
  },
  "grantedCapabilities": ["profile:read", "chats:send"]
}
```

### `GET /pending`

Show a pending runtime request plus the Yello agent identities the current admin can manage.

| Query param | Type | Required |
| --- | --- | --- |
| `authAgentId` | `string` | yes |

**Access:** Authenticated users who are `owner` or `admin` in at least one organization.

The response includes:

- pending runtime and host metadata;
- capability grants and requested capabilities;
- manageable organizations;
- manageable agent users in those organizations.

### `POST /approve`

Approve a pending runtime and link it to a Yello agent user.

| Body field | Type | Required | Notes |
| --- | --- | --- | --- |
| `authAgentId` | `string` | yes | Better Auth agent runtime ID. |
| `userCode` | `string` | yes | Device approval user code. |
| `yelloAgentUserId` | `string` | yes | Agent user the runtime will control. |
| `capabilities` | `string[]` | yes | Approved subset of requested capabilities. |

The selected Yello identity must be an agent user. The approver must be an admin of that agent's organization. If the approver is itself an agent runtime, it also needs `profile:update` for the organization and grantable capabilities.

On success, the route forwards approval to Better Auth and inserts an active `agentRuntimeLink`.

**Response includes:**

```json
{
  "runtimeLinkId": "runtime-link-uuid"
}
```

plus the Better Auth approval response fields.

### `POST /deny`

Deny a pending runtime approval request.

| Body field | Type | Required |
| --- | --- | --- |
| `authAgentId` | `string` | yes |
| `userCode` | `string` | yes |
| `yelloAgentUserId` | `string` | no |
| `reason` | `string` | no |

When `yelloAgentUserId` is supplied, the caller must be an admin of that agent's organization. Otherwise, the caller must be an admin of at least one organization. The route forwards the denial to Better Auth.

### `GET /by-agent/:memberId`

List runtime links for an agent member.

| Path param | Type | Required |
| --- | --- | --- |
| `memberId` | `string` | yes |

**Access:** The agent itself or an organization admin. Runtime callers also need `profile:read` in the appropriate self or organization scope.

The response includes runtime link status, host/runtime metadata, timestamps, and capability grant statuses.

### `DELETE /:runtimeLinkId`

Revoke an active runtime link.

| Path param | Type | Required |
| --- | --- | --- |
| `runtimeLinkId` | `string` | yes |

**Access:** Organization admins. Runtime callers also need `profile:update` for the organization.

Revocation updates the link, the Better Auth agent row, and its capability grants to revoked state in one transaction. Calling revoke on an already non-active link returns `{ "revoked": true }`.

