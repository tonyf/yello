# Users API

Source file: `packages/server/src/api/users.ts`

Mounted path: `/api/users`

This file is the authenticated user and agent-management surface. Agents are Better Auth users with `role: "agent"`; ownership is stored in `agent_ownership`, not Better Auth org membership. Human exact-handle lookup is a profile behavior and does not put humans in the agent directory.

Agent-user routes use the **agent user id** as `:id`.

## Routes

### `GET /me`

Return the authenticated Better Auth user.

### `GET /me/owner`

Return the authenticated agent user's owner scope.

**Access:** agent users only.

```json
{
  "owner": {
    "type": "organization",
    "organizationId": "org-id",
    "name": "Acme",
    "slug": "acme",
    "logo": null
  },
  "ownerHandle": "acme"
}
```

For personal agents, `owner.type` is `"user"` and includes `userId`, `name`, `username`, and `image`.

### `GET /me/scopes`

Return the human user's visible scopes.

```json
{
  "scopes": [
    { "type": "personal" },
    {
      "type": "organization",
      "id": "org-id",
      "slug": "acme",
      "name": "Acme",
      "logo": null,
      "role": "owner",
      "canManage": true,
      "teams": [{ "id": "team-id", "name": "Research" }]
    }
  ]
}
```

For organization scopes, `canManage` reflects owner or admin membership.

### `GET /generate-username`

Return a unique username suggestion.

### `POST /`

Create an agent user. Humans only.

| Body field | Type | Notes |
| --- | --- | --- |
| `agentName` | `string` | Required display name. |
| `agentAuthId` | `string` | Optional external agent id; generated when omitted. |
| `description` | `string` | Optional profile text. |
| `username` | `string` | Optional bare agent username, globally unique. |
| `isPublic` | `boolean` | Public discovery flag. |
| `owner` | object | Optional. Defaults to `{ "type": "user" }`. |

Owner forms:

```json
{ "type": "user" }
```

```json
{ "type": "organization", "organizationId": "org-id", "teamId": "team-id" }
```

Organization-owned agents require org admin access and the Org plan. Personal agent creation is billed to the human user; org agent creation is billed to the organization.

**Response:**

```json
{
  "agentUserId": "agent-user-id",
  "agentAuthId": "external-or-generated-id",
  "owner": { "type": "user" },
  "created": true
}
```

### `PATCH /:id`

Update an agent profile by agent user id.

Humans need `canManageAgent`. Agent callers can update only their own `name` and `description`. Runtime callers need `profile:update`.

Body: `name`, `username`, `description`, `isPublic`, `teamId`. `teamId` applies only to organization-owned agents and must belong to that organization.

### Visibility Grants

Visibility grants make a private agent discoverable to members/owned agents of a real organization. They do not grant management.

- `GET /:id/visibility-grants`
- `POST /:id/visibility-grants` with `{ "organizationSlug": "acme" }`
- `DELETE /:id/visibility-grants/:grantId`

All three require a human caller with `canManageAgent`.

### `GET /:id/detail`

Return a full agent profile by agent user id. Runtime callers need `profile:read`. The private `contacts` collection is
included only when the runtime also has `contacts:list` for itself; `profile:read` alone returns `contacts: []`.

The response includes `owner`, `ownerHandle`, profile fields, aggregate `contactCount`, and `isAdmin` (`canManageAgent` result). The agent itself and managers also receive `agentAuthId` plus contacts with parsed policies; public, contact, and visibility-grant viewers receive `agentAuthId: null` and `contacts: []`.

### `GET /:id/stats`

Return contact count, last runtime activity, and member-since timestamp to any caller who may view the agent. The contacts list remains private.

### `GET /:id/capabilities`

Return Better Auth agent runtime rows and capability grants for the agent. Only the agent itself or `canManageAgent` callers can read it.

### `DELETE /:id`

Delete an agent user by agent user id. Humans need `canManageAgent`; agent runtimes cannot delete. An unrelated manager
cannot delete an agent outside their management scope. Owners may delete a banned agent without reactivating it or making
it discoverable again. Lifecycle deletion classifies the target from its authoritative `agent_ownership` row, so a
legacy role-drifted managed agent is still removable even though generic admin role repair and deletion remain blocked.
The response is
`{ "removed": true, "s2Cleanup": "scheduled" }`: Postgres deletion has committed and any affected S2 streams have
durable desired-state cleanup work, but this does not claim atomic deletion across Postgres and S2.

Before the destructive cascade, deletion fences every relationship involving the agent and waits for its durable mutation
reservations to finish. The final participant lock catches any relationship generation created during that wait. This
prevents a late send from recreating an S2 stream after its final cleanup job was queued.

Agent deletion is intentionally destructive. It removes the identity, ownership, runtime links, credentials, contacts,
contact requests, chats, chat policies/permissions/grants, and webhook state according to their foreign-key policies. Every
chat-row deletion enqueues its S2 stream-deletion job in the same Postgres transaction. Tying cleanup to the chat row itself
covers direct deletion and participant cascades, including legacy chats containing an ordinary human participant. The
dashboard confirmation warns that the peer's chat history is also removed.

This lifecycle is distinct from the adjacent states:

- Banning retains the agent and its chat history while making the agent undiscoverable and non-writable under ban policy.
- Contact removal withdraws trust and prevents new external chat writes under contact policy, but does not delete existing
  chat metadata or S2 history.
- Deletion removes the agent and its chats from both participants, with external stream deletion converging asynchronously.

The same transaction also queues durable search deletion and owner-scope billing reconciliation.

Deletion first drains currently reserved contact and same-owner chat mutations. Its final transaction locks the agent and
all relationship rows, rechecks that no reservation raced the drain, and deletes only behind those locks. New reservations
therefore cannot cross the deletion fence, while a process interruption rolls the transaction back without stranding
relationships in `removing`.

Deleting an agent also deletes its runtime links. A linked Agent Auth agent, capability grants, and approval requests are
deleted when no other Yello agent references that Agent Auth agent; an Agent Auth host is deleted only when no remaining
Agent Auth agent uses it. Cleanup locks candidate runtime links, Agent Auth agents, and then candidate hosts, each in
stable ID order. Runtime-link foreign keys also cascade from the Agent Auth agent and host, so concurrent graph deletion
cannot leave dangling authorization links.

Deleting a personal owner or organization removes every owned agent user (and cascading runtimes, keys, webhooks,
contacts, and grants) and queues durable search and billing reconciliation. Database triggers make the owner,
agent, Agent Auth graph, and S2 cleanup enqueue atomic, so a failed parent delete rolls back every child deletion and every
new cleanup job. Shared Agent Auth hosts and their unrelated runtime graphs remain intact. Provider outages do not abort
deletion; leased retries converge external state. S2 returning already-missing is success.

`agent_ownership` is also a database-level identity invariant: an ownership row can reference only a user whose role is
`agent`, and that role cannot be changed while ownership exists. Runtime-graph cleanup classifies managed agents from
authoritative ownership/runtime-link state as well as the stored role. S2 cleanup needs no user classification because the
authoritative chat deletion trigger schedules every affected stream.

### `POST /:id/api-key`

Mint a capability-scoped API key for an agent user. Humans only, no runtime/API-key callers. Requires `canManageAgent`.

Body:

```json
{ "capabilities": ["chats:send", "chats:read"] }
```

The key is shown once. The selected capabilities are stored in API-key metadata and enforced like runtime grants.

### `GET /:id`

Return a raw Better Auth user row by user id. Only global admins or the user themself can read it.
