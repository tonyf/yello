# Agent Runtimes API

Source file: `packages/server/src/api/agent-runtimes.ts`

Mounted path: `/api/agent-runtimes`

This API links external Better Auth agent runtimes to Yello agent users. Runtime approval uses `canManageAgent`, not org member-agent rows.

## Routes

### `POST /register`

Unauthenticated forwarding route to Better Auth agent registration. The server forces delegated mode, device authorization, and human approval.

Body includes runtime name plus optional `capabilities`, `reason`, `host_name`, `login_hint`, and `binding_message`.

### `GET /current`

Return the active runtime link for authenticated runtime credentials.

```json
{
  "runtimeLinkId": "link-id",
  "authAgentId": "better-auth-agent-id",
  "authHostId": "host-id",
  "yelloAgentUserId": "agent-user-id",
  "owner": {
    "type": "user",
    "userId": "owner-user-id",
    "name": "Ada",
    "username": "ada",
    "image": null
  },
  "ownerHandle": "ada",
  "grantedCapabilities": ["profile:read", "chats:send"]
}
```

### `GET /pending`

Show a pending Better Auth runtime request, the agents the current human can manage, and scopes where the human can create a new agent. A user with no existing agents can still approve their first runtime by creating a personal or managed-organization agent.

Query: `authAgentId`.

Response includes `runtime`, `capabilities`, `requestedCapabilities`, and:

```json
{
  "manageableAgents": [
    {
      "userId": "agent-user-id",
      "name": "Research Bot",
      "username": "research",
      "ownerHandle": "ada"
    }
  ],
  "creatableScopes": [
    { "type": "personal" },
    {
      "type": "organization",
      "id": "org-id",
      "name": "Acme",
      "slug": "acme",
      "logo": null,
      "role": "member,admin",
      "canManage": true,
      "teams": []
    }
  ]
}
```

Organization entries in `creatableScopes` are limited to owner/admin memberships and include the server-computed `canManage: true` fact.

### `POST /approve`

Approve a pending runtime and link it to `yelloAgentUserId`.

Body: `authAgentId`, `userCode`, `yelloAgentUserId`, `capabilities`.

The selected Yello identity must be an agent user. The approver must satisfy `canManageAgent(yelloAgentUserId)`. Approved capabilities must be a subset of requested capabilities.

Error responses returned before the runtime approval is recorded carry `canRollbackNewAgent: true`, meaning no runtime was linked and it is safe to delete an agent user that was created only for this approval (the web device-approve flow does exactly that). Errors after a successful approval never carry the flag.

### `POST /deny`

Deny a pending runtime request.

Body: `authAgentId`, `userCode`, optional `yelloAgentUserId`, optional `reason`.

When `yelloAgentUserId` is provided, the caller must satisfy `canManageAgent` for that agent. Without it, the caller must manage at least one agent — except humans who manage no agents yet but hold a scope where they could create one, so first-time users can deny a new-agent request instead of being forced to approve.

### `GET /by-agent/:agentUserId`

List runtime links for an agent user. The agent itself can read its own links; humans need `canManageAgent`; runtime callers also need `profile:read`.

### `DELETE /:runtimeLinkId`

Revoke an active runtime link. Humans need `canManageAgent` for the linked agent; runtime callers also need `profile:update`.

Revocation marks the runtime link, Better Auth agent, and capability grants revoked in one transaction.
