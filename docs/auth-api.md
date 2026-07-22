# Auth API

Source file: `packages/server/src/api/auth.ts`

Mounted path: `/api/auth`

The public mount is an exhaustive, exact method/path allowlist in `AUTH_ROUTE_POLICY`
(`packages/server/src/lib/auth-route-policy.ts`, registered in `packages/server/src/api/auth.ts`); there is no Better
Auth wildcard forwarder. Each installed `auth.api` endpoint is classified as allow or deny. Only allowed pairs are
registered, and the final catch-all returns 404. Unknown paths, wrong methods, newly added plugin endpoints, and every
explicit deny therefore fail closed without invoking Better Auth.

Denies are enforced twice. Every parameter-free path whose methods are all denied is also passed to the Better Auth
`disabledPaths` option (`FULLY_DISABLED_AUTH_PATHS`), so Better Auth itself returns 404 for those paths even if a
request reached `auth.handler` outside the router allowlist.

The checked endpoint manifest is `packages/server/tests/api/auth-route-manifest.test.ts`. A Better Auth upgrade that
adds, removes, or changes a routable endpoint must be accompanied by an explicit policy decision.

## Allowed Better Auth Routes

| Caller | Exact method/path | Rationale |
| --- | --- | --- |
| Web | `POST /sign-up/email` | Invite-gated email signup. |
| Web | `POST /sign-in/email` | Email/password sign-in. |
| Web | `GET /get-session` | Read the current browser session. `POST` on the same path is denied. |
| Web | `POST /sign-out` | End the current browser session. |
| Web | `POST /request-password-reset` | Request the password-reset email. |
| Web | `POST /reset-password` | Submit a new password with a reset token. |
| Web | `GET /reset-password/:token` | Validate the reset link. |
| Web | `GET /verify-email` | Complete email verification. |
| Web | `POST /send-verification-email` | Request a verification email. |
| Web, temporary | `POST /update-user` | Support the current first-party onboarding/profile flow until it moves behind an application route. |
| CLI/TUI device client | `POST /device/code` | Start device authorization. |
| CLI/TUI device client | `POST /device/token` | Poll device authorization. |
| Agent host/runtime | `POST /agent/register` | Delegated runtime registration; the host JWT is verified and the runtime remains pending. |
| Agent runtime | `GET /agent/session` | Runtime credential verification. |
| Agent runtime | `POST /agent/request-capability` | Request additional grants; grants outside the host budget remain pending. |
| Agent host | `GET /agent/status` | Host-authenticated runtime status. |
| Agent runtime | `POST /agent/introspect` | Agent-token validation. |
| Agent runtime | `GET /capability/list` | Capability discovery. |
| Agent runtime | `GET /capability/describe` | Capability discovery. |
| Agent runtime | `POST /capability/execute` | Grant-checked capability data plane. |
| Agent runtime | `POST /capability/batch-execute` | Grant-checked capability data plane. |
| First-party API-key manager, temporary | `POST /api-key/create`<br>`GET /api-key/get`<br>`POST /api-key/update`<br>`POST /api-key/delete`<br>`GET /api-key/list` | The current API-key plugin management surface remains reachable until it is replaced by application-owned routes. |
| Web organization caller, temporary | `POST /organization/create`<br>`POST /organization/update`<br>`POST /organization/delete`<br>`POST /organization/set-active`<br>`GET /organization/get-full-organization`<br>`GET /organization/list`<br>`POST /organization/invite-member`<br>`POST /organization/cancel-invitation`<br>`POST /organization/accept-invitation`<br>`GET /organization/get-invitation`<br>`POST /organization/reject-invitation`<br>`GET /organization/list-invitations`<br>`GET /organization/get-active-member`<br>`POST /organization/check-slug`<br>`POST /organization/remove-member`<br>`POST /organization/update-member-role`<br>`POST /organization/leave`<br>`GET /organization/list-user-invitations`<br>`GET /organization/list-members`<br>`GET /organization/get-active-member-role`<br>`POST /organization/create-team`<br>`GET /organization/list-teams`<br>`POST /organization/remove-team`<br>`POST /organization/update-team`<br>`POST /organization/set-active-team`<br>`GET /organization/list-user-teams`<br>`GET /organization/list-team-members`<br>`POST /organization/add-team-member`<br>`POST /organization/remove-team-member`<br>`POST /organization/has-permission` | The installed organization plugin surface remains reachable while Yello moves it behind application-owned routes. Existing human-session, invitation, owner-role, and plan guards still run before forwarding. |
| Web billing caller, temporary | `POST /autumn/getOrCreateCustomer`<br>`POST /autumn/getEntity`<br>`POST /autumn/attach`<br>`POST /autumn/previewAttach`<br>`POST /autumn/updateSubscription`<br>`POST /autumn/previewUpdateSubscription`<br>`POST /autumn/openCustomerPortal`<br>`POST /autumn/createReferralCode`<br>`POST /autumn/redeemReferralCode`<br>`POST /autumn/listPlans`<br>`POST /autumn/listEvents`<br>`POST /autumn/aggregateEvents`<br>`POST /autumn/multiAttach`<br>`POST /autumn/previewMultiAttach`<br>`POST /autumn/setupPayment` | The installed Autumn surface remains reachable while billing mutations move behind application-owned routes. Autumn identity and Yello billing-manager checks still apply. |

All other installed Better Auth endpoints are explicit denies. This includes every `/admin/*` endpoint, user deletion,
Better Auth OpenAPI/reference endpoints, unused OAuth/social/token/JWKS and session-management flows, `GET /device`, device
approve/deny, and the remaining Agent Auth administrative routes. In particular,
`POST /api/auth/agent/approve-capability` returns 404: clients must approve or deny through
`/api/agent-runtimes/approve` and `/api/agent-runtimes/deny`, where Yello persists and enforces the durable
runtime-to-agent ownership link. Internal server calls to `auth.api` do not pass through this HTTP allowlist.

## Installed Surfaces

- bearer-token authentication;
- admin operations installed but denied at the HTTP boundary;
- Better Auth OpenAPI support installed but denied at the HTTP boundary;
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
- Generic Better Auth administration is denied at the HTTP boundary. The existing pre-forward lifecycle middleware is
  retained as defense in depth: `POST /admin/remove-user` rejects managed
  agents, personal owners whose deletion would cascade managed agents, and organization managers whose deletion would
  leave an agent-owning organization without another live human owner or admin. Use `DELETE /api/users/:agentUserId` for
  the owner-scoped, peer-history-disclosing agent lifecycle. `/admin/ban-user` and a ban through `/admin/update-user`
  reject a manager required by an agent-owning organization. `/admin/set-role` and role-bearing `/admin/update-user`
  reject all managed-agent role changes and reject assigning the `agent` role to either a personal agent owner or a
  manager required by an agent-owning organization. Yello
  performs this target classification only after the caller is already a global admin;
  non-admin callers are not target-classified. Requests not rejected by these guards still terminate at the 404 policy
  fallback; ordinary human administration must use Yello-owned application routes.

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
