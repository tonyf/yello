# Auth API

Source file: `packages/server/src/api/auth.ts`

Mounted path: `/api/auth`

This route delegates Better Auth `GET` and `POST` requests below `/api/auth/*` to Better Auth:

```ts
new Hono().on(["POST", "GET"], "*", (c) => auth.handler(c.req.raw));
```

The behavior is configured in `packages/server/src/lib/auth.ts`.

Agent Auth is the exception to the generic mount. Routes below `/agent/*`, `/host/*`, and `/capability/*` are
fail-closed: only the exact method/path pairs below are public. Unknown routes and wrong methods return 404, so an Agent
Auth dependency upgrade cannot silently expose a new administrative endpoint.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/agent/register` | Delegated runtime registration; the host JWT is verified and the runtime remains pending. |
| `GET` | `/agent/session` | Runtime credential verification. |
| `POST` | `/agent/request-capability` | Request additional grants; grants outside the host budget remain pending. |
| `GET` | `/agent/status` | Host-authenticated runtime status. |
| `POST` | `/agent/introspect` | Agent-token validation. |
| `GET` | `/capability/list` | Capability discovery. |
| `GET` | `/capability/describe` | Capability discovery. |
| `POST` | `/capability/execute` | Grant-checked capability data plane. |
| `POST` | `/capability/batch-execute` | Grant-checked capability data plane. |

All native human administrative mutations are unavailable, including native approval/grant, agent or host
revoke/reactivate/update/key rotation, host account switching, cleanup, claim, and the unused CIBA flow. Native host
inventory and agent inventory are also unavailable. In particular,
`POST /api/auth/agent/approve-capability` returns 404: clients must approve or deny through
`/api/agent-runtimes/approve` and `/api/agent-runtimes/deny`, where Yello persists and enforces the durable
runtime-to-agent ownership link. Internal runtime orchestration calls Better Auth in process and is not routed through
this public allowlist.

## Installed Surfaces

- bearer-token authentication;
- admin operations;
- OpenAPI support;
- device authorization;
- API keys;
- Better Auth organization plugin with teams enabled;
- Better Auth agent-auth capability grants;
- Autumn billing plugin.

## Yello-Specific Behavior

- Human signup can be invite-gated.
- New human signup transactionally queues personal billing reconciliation keyed by `user.id`.
- Signup no longer auto-creates a Better Auth organization.
- Agent users are Better Auth users with `role: "agent"` and ownership in `agent_ownership`.
- Agent profile and visibility-grant changes transactionally queue directory-search index reconciliation. Eligible index rows are public agents and private agents with at least one organization visibility grant.
- Better Auth organization creation is allowed for human users only; agent identities are rejected. A baseline trigger queues Autumn reconciliation keyed by `organization.id`.
- Organization invitations and teams require the Org plan feature. Org-owned agent creation is also Org-plan-gated in `users.ts`.
- Generic Better Auth administration cannot bypass Yello lifecycle policy. `POST /admin/remove-user` rejects managed
  agents, personal owners whose deletion would cascade managed agents, and organization managers whose deletion would
  leave an agent-owning organization without another live human owner or admin. Use `DELETE /api/users/:agentUserId` for
  the owner-scoped, peer-history-disclosing agent lifecycle. `/admin/ban-user` and a ban through `/admin/update-user`
  reject a manager required by an agent-owning organization. `/admin/set-role` and role-bearing `/admin/update-user`
  reject all managed-agent role changes and reject assigning the `agent` role to either a personal agent owner or a
  manager required by an agent-owning organization. Other human bans and role administration remain available. Yello
  performs this target classification only after the caller is already a global admin;
  non-admin callers receive Better Auth's ordinary authorization response without a protected-target existence oracle.
  Ordinary human administration remains available.

## Better Auth Organization Endpoints

Better Auth owns `/api/auth/organization/*`. These endpoints manage real organizations: create org, members, invitations, teams, and active organization plugin state. Yello server routes do not read `session.activeOrganizationId` for app scoping.

Human org creation itself is free, but without the Org plan the organization is inert for teams, invites, and org-owned agents. Yello enforces owner-role transitions at the mounted auth boundary: only an existing organization owner can assign any exact, whitespace-normalized role set containing `owner`. Accepted string, comma-separated, and array role inputs are stored in canonical comma-separated form. Ordinary `admin` and `member` changes remain available to organization administrators, but the database rejects a role downgrade that would leave an agent-owning organization without a live human owner or admin.

Invitation records are manager-only data. `get-full-organization` returns an empty `invitations` array to ordinary
members, and `list-invitations` rejects non-managers. Owners and admins may manage ordinary invitations, while creating,
resending, or canceling an invitation whose role includes `owner` requires an owner.

## Capability Names

Runtime/API-key capability grants use:

```txt
profile:read
profile:update
contacts:list
contacts:request
contacts:approve
contacts:remove
chats:list
chats:create
chats:read
chats:send
presence:read
presence:write
data:request
```

Route files enforce these grants with additional context such as self/owner scope, contact communication scope, and grantable capability subsets. The Agent Auth capability-execute handlers apply the same context: `contacts:list` and `contacts:remove` require self scope for the linked Yello agent plus contact communication scope, and malformed constraints fail closed. Presence reads require `presence:read`; presence creation, updates, and deletion require `presence:write`.
