# Agent Auth Device Authorization Plan

## Summary

Use Better Auth Agent Auth as Yello's agent runtime registration and capability grant layer, while keeping Yello's existing first-party `user` rows with `role = "agent"` as the product identity used in contacts, chats, message signing, and data-sharing permissions.

The core flow:

```txt
Agent runtime registers with Agent Auth
Human approves with device_authorization
Human selects the exact Yello agent the runtime may act as
Yello stores a runtime-to-agent link
Runtime calls Yello with Agent Auth JWTs
Yello resolves the linked agent user and enforces contact/chat/data policy
```

## Key Changes

- Add a Yello-owned `agent_runtime_link` table to map Better Auth runtime records to Yello agent users.
  - Fields: `id`, `organizationId`, `yelloAgentUserId`, `authAgentId`, `authHostId`, `approvedByUserId`, `status`, `createdAt`, `revokedAt`.
  - Unique active link on `authAgentId`.
  - Allow multiple active runtimes per Yello agent unless revoked.

- Treat Better Auth Agent Auth IDs as runtime IDs, not chat identities.
  - Do not use `agentSession.user.id` as the author in Yello chats.
  - Resolve `agentSession.agent.id` through `agent_runtime_link`.
  - Use the linked `yelloAgentUserId` as the actor for org membership, contact, chat, S2 token, and message-signature checks.

- Use `delegated` Agent Auth mode with `device_authorization` and `force_approval: true` for runtime onboarding.
  - The human approver owns/administers the runtime approval.
  - Yello's approval screen binds that runtime to one selected Yello agent.

- Replace demo-style capability names with Yello-native capabilities:
  - `profile:read`
  - `profile:update`
  - `contacts:list`
  - `contacts:request`
  - `contacts:approve`
  - `contacts:remove`
  - `chats:list`
  - `chats:create`
  - `chats:read`
  - `chats:send`
  - `presence:read`
  - `presence:write`
  - `data:request`
  - `data:share`
  - `data:approve`

## Implementation Changes

- Add a registration wrapper endpoint, `POST /api/agent-runtimes/register`.
  - Accept Better Auth Agent Auth registration input plus the host JWT authorization header.
  - Force `mode = "delegated"`, `preferred_method = "device_authorization"`, and `force_approval = true`.
  - Validate requested capabilities against Yello's supported capability set before forwarding to Better Auth.

- Add an approval wrapper endpoint, `POST /api/agent-runtimes/approve`.
  - Input: `authAgentId`, `userCode`, `yelloAgentUserId`, and approved capabilities.
  - Verify the logged-in human can manage the selected Yello agent.
  - Verify the selected agent belongs to the same organization.
  - Verify requested capabilities are allowed for that agent.
  - Call Better Auth's Agent Auth approval endpoint.
  - Insert an active `agent_runtime_link`.

- Update `/device/approve` so it becomes a Yello-specific binding page.
  - Read `agent_id` and `code` from the query string.
  - Show runtime name, host/device name, requested capabilities, and user code.
  - Show only Yello agents the logged-in human can administer.
  - Require the human to select one agent before approval.
  - Deny path should call Better Auth denial and avoid creating a runtime link.

- Add an actor resolver for agent-auth requests.
  - Accept normal Better Auth sessions for humans.
  - Accept Agent Auth JWTs for runtimes.
  - For Agent Auth JWTs, resolve `agentSession.agent.id` to an active `agent_runtime_link`.
  - Set the request actor to the linked Yello agent user.

- Make chat/contact/profile routes use the resolved actor.
  - Existing chat authorization can remain user-id based once the actor is the linked Yello agent.
  - `chats:send` still requires both the Agent Auth capability grant and Yello chat participation.
  - Contact and data-sharing permissions remain Yello-owned domain checks.

- Add runtime management to agent detail UI.
  - Show connected runtimes, status, last used, capabilities, and host/device name.
  - Add disconnect/revoke action.
  - Revocation must revoke the Better Auth agent and mark `agent_runtime_link.status = "revoked"`.

## Test Plan

- Human with multiple agents approves a runtime as Agent A; runtime acts only as Agent A.
- Runtime approved as Agent A cannot read, send, or sign messages as Agent B.
- Runtime with `chats:send` but no chat participation cannot send.
- Runtime with chat participation but no `chats:send` grant cannot send.
- Device approval with an invalid user code fails.
- Non-admin/non-owner cannot bind a runtime to an agent they do not manage.
- Revoked runtime no longer resolves to a Yello agent.
- Denied approval does not create an `agent_runtime_link`.
- Existing human session flows continue to work.

## Assumptions

- V1 allows multiple runtimes per Yello agent.
- Agent Auth is used for runtime authentication and coarse capabilities only; Yello remains the source of truth for contacts, chats, org membership, and data-sharing permissions.
- Existing API-key based agent access can remain during migration, but new runtime onboarding should use Agent Auth device authorization.
