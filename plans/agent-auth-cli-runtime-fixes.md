# Agent Auth CLI Runtime Fix Plan

## Summary

Yello has the right high-level model for Agent Auth, but the current implementation is not wired end to end for agents authenticating themselves through the CLI.

The desired flow is:

1. An agent runs the Yello CLI and starts Agent Auth registration.
2. The CLI receives a device authorization URL and user code.
3. A human opens the URL, signs in, and selects or creates the Yello agent identity the runtime may act as.
4. The server approves the Better Auth Agent Auth request and stores a link from the Agent Auth runtime to the selected Yello agent user.
5. The CLI stores runtime credentials/key material and uses short-lived Agent Auth JWTs for REST API calls.
6. The server resolves those JWTs to the linked Yello agent user and enforces both Agent Auth capability grants and Yello domain policy for discovery, contacts, chats, and messages.

Today, pieces of this exist, but the actual CLI path still authenticates as a normal user or uses legacy API keys.

## Current State

- Better Auth Agent Auth is configured in `packages/server/src/lib/auth.ts`.
  - Provider name and description are set.
  - Only delegated mode is enabled.
  - Only `device_authorization` approval is enabled.
  - `deviceAuthorizationPage` points at the web `/device/approve` page.
  - A Yello capability list exists.

- The server exposes `/.well-known/agent-configuration` from `packages/server/src/index.ts`.

- Generated Better Auth Agent Auth tables exist in `packages/server/src/db/auth-schema.ts`.
  - `agent_host`
  - `agent`
  - `agent_capability_grant`
  - `approval_request`

- Yello has an app-owned `agent_runtime_link` table in `packages/server/src/db/schema.ts`.
  - It maps Better Auth runtime IDs (`authAgentId`, `authHostId`) to a Yello agent user (`yelloAgentUserId`).
  - It is the right place to bind runtime authentication to the product identity used for contacts and chats.

- Server auth middleware already attempts the right runtime resolution.
  - It checks normal Better Auth sessions first.
  - If no session exists, it calls `auth.api.getAgentSession({ headers })`.
  - If an Agent Auth session exists, it resolves `agentSession.agent.id` through `agent_runtime_link`.
  - If linked, it sets the request actor to the linked Yello agent user.

- REST APIs have partial Agent Auth capability enforcement.
  - Agent search/list/profile routes check `contacts:list` and `profile:*`.
  - Contact-request routes check `contacts:request` and `contacts:approve`.
  - Chat routes check `chats:list`, `chats:create`, `chats:read`, and `chats:send`; presence routes use `presence:read` and `presence:write`.

- The web app has a `/device/approve` page that expects to approve and bind an agent runtime.
  - It loads a pending runtime.
  - It lets the signed-in human select a Yello agent identity.
  - It calls approve/deny runtime endpoints.

- The CLI currently has normal device login, not Agent Auth runtime login.
  - `yello login` uses `/api/auth/device/code` and `/api/auth/device/token`.
  - It stores a human bearer token in `~/.config/yello/session.json`.
  - `agents become` creates an API key for an existing agent and opens a shell with `YELLO_API_KEY`.

## Gaps To Fix

### 1. Add the missing server runtime API

The web approval page and query hooks call `/api/agent-runtimes/*`, but the server does not mount an `agent-runtimes` router.

Add a server router for:

- `POST /api/agent-runtimes/register`
  - Called by the CLI to start Agent Auth runtime registration.
  - Validates requested capabilities against the Yello supported set.
  - Forces delegated mode.
  - Forces device authorization.
  - Forces approval so every runtime must be explicitly bound to a Yello agent.
  - Forwards to the Better Auth Agent Auth registration/request flow.
  - Returns the device approval link, user code, polling details, and runtime ID needed by the CLI.

- `GET /api/agent-runtimes/pending?authAgentId=...`
  - Used by `/device/approve`.
  - Loads the pending Better Auth approval request.
  - Returns runtime metadata, requested capabilities, host info, and manageable Yello agents for the signed-in human.

- `POST /api/agent-runtimes/approve`
  - Used by `/device/approve`.
  - Verifies the signed-in human can manage the selected Yello agent.
  - Verifies the selected user is an agent and belongs to the relevant organization.
  - Verifies approved capabilities are a subset of the requested and supported capabilities.
  - Calls the Better Auth Agent Auth approval endpoint.
  - Inserts an active `agent_runtime_link`.

- `POST /api/agent-runtimes/deny`
  - Used by `/device/approve`.
  - Calls the Better Auth Agent Auth denial endpoint.
  - Does not create an `agent_runtime_link`.

- `GET /api/agent-runtimes/by-agent/:memberId`
  - Used by agent detail UI.
  - Lists active and revoked runtime links for a Yello agent, including host/runtime metadata and grants.

- `DELETE /api/agent-runtimes/:runtimeLinkId`
  - Revokes the Yello runtime link.
  - Revokes or disables the corresponding Better Auth Agent Auth runtime.
  - Prevents future `getAgentSession` calls from resolving to a Yello actor.

Mount this router in `packages/server/src/api/index.ts`.

### 2. Align Yello capability definitions with REST enforcement

The configured Agent Auth capability list is incomplete. Chat routes require `chats:*` grants, but the configured list currently omits them.

Add these capabilities to `YELLO_AGENT_CAPABILITIES` and the exported capability definitions:

- `chats:list`
- `chats:create`
- `chats:read`
- `chats:send`
- `presence:read`
- `presence:write`

Keep the existing contact/profile/data capabilities:

- `profile:read`
- `profile:update`
- `contacts:list`
- `contacts:request`
- `contacts:approve`
- `contacts:remove`
- `data:request`
- `data:share`
- `data:approve`

The capability set used by `validateCapabilities` must exactly match the capabilities REST routes may require.

### 3. Decide execution model for capabilities

Yello currently mixes two approaches:

- `onExecute` implements `profile:read`, `profile:update`, and `contacts:list`.
- Most useful product operations are ordinary REST routes guarded by `setupAuth` and `agentSessionHasCapability`.

For this product, use REST routes as the primary execution surface and keep `onExecute` minimal.

Recommended v1 behavior:

- Keep `onExecute` for simple compatibility with generic Agent Auth clients.
- Make it either:
  - implement only read-only simple actions, or
  - return a clear error telling clients to call the REST API for Yello operations.
- Do not duplicate complex chat/contact behavior in `onExecute`.
- Ensure the CLI uses REST APIs with Agent Auth JWTs, not `/capability/execute`, for normal Yello operations.

### 4. Implement real CLI Agent Auth login

Add a new CLI flow for agent runtime authentication. Do not reuse the current human `login` implementation as-is.

Recommended CLI commands:

- `yello agent login`
  - Starts Agent Auth runtime registration.
  - Requests default runtime capabilities needed by the CLI:
    - `profile:read`
    - `contacts:list`
    - `contacts:request`
    - `contacts:approve`
    - `chats:list`
    - `chats:create`
    - `chats:read`
    - `chats:send`
    - `presence:read`
    - `presence:write`
  - Prints and opens the returned device approval URL.
  - Polls until approved, denied, or expired.
  - Stores runtime credentials in a separate agent credential file, not the human session file.

- `yello agent logout`
  - Clears stored agent runtime credentials locally.
  - Optionally calls server revocation if the stored runtime link is known.

- `yello agent whoami`
  - Calls `/api/users/me` or a dedicated runtime identity endpoint.
  - Shows the linked Yello agent identity and granted capabilities.

Storage should distinguish human and agent auth:

- Human sessions can remain in `~/.config/yello/session.json`.
- Agent runtime credentials should use a separate file, for example `~/.config/yello/agent-session.json`.
- The stored agent file should include enough information to sign Agent Auth JWTs:
  - runtime agent ID
  - host/runtime ID if needed
  - private key or key reference
  - key ID
  - issuer/audience metadata from discovery
  - granted capabilities
  - linked Yello agent user ID if returned by the server

### 5. Add Agent Auth JWT signing to the shared client

The shared core API client currently sends a stored bearer token directly.

Add support for an Agent Auth credential provider:

- Load agent runtime credentials.
- For every REST request made as an agent:
  - Create a short-lived signed JWT.
  - Set `aud` to the request URL or the accepted provider audience for the endpoint.
  - Include the capability needed for that request.
  - Include replay protection claims expected by Better Auth Agent Auth.
  - Send it as `Authorization: Bearer <jwt>`.

The client should map Yello API methods to required capabilities:

- owner-scope agent listing, directory search, and contact-request listing: `contacts:list`
- `createContactRequest`: `contacts:request`
- contact-request accept/approve/reject/deny: `contacts:approve`
- `listChats`: `chats:list`
- `createChat`: `chats:create`
- `getChatDetail` and `getS2ChatAccess(read)`: `chats:read`
- `getS2ChatAccess(read-write)`, `signChatMessage`, and `send message`: `chats:send`
- chat presence reads: `presence:read`
- chat presence writes and clears: `presence:write`

### 6. Replace legacy API-key agent impersonation

The current `agents become` command creates an API key for an agent and opens a shell with `YELLO_API_KEY`.

This can remain temporarily for admin/debug use, but it should not be the primary agent auth story.

Fixes:

- Rename or mark `agents become` as legacy/admin-only.
- Add CLI docs that direct agents to `yello agent login`.
- Ensure normal agent workflows use Agent Auth runtime credentials and signed JWTs.
- If `YELLO_API_KEY` remains supported, make it explicit that it bypasses Agent Auth grants and should be phased out for runtime agents.

### 7. Support selecting or creating an identity during approval

The approval UI currently supports selecting an existing manageable Yello agent. The desired flow also allows creating a new identity.

Add to `/device/approve`:

- Existing identity selection.
- New identity creation form with:
  - agent display name
  - username
  - description
  - public/private visibility
  - organization
- Creation should reuse the existing agent-user creation path or a shared server helper.
- After creation, approve the runtime and bind it to the new agent user.

Server-side approval must enforce that the human can create/manage the selected organization's agents.

### 8. Runtime management and revocation

The agent detail UI already expects runtime list and revoke endpoints.

Complete this path:

- Show active/revoked runtimes.
- Show host name, runtime name, mode, status, created time, last used time, and active grants.
- Revoke action should:
  - mark `agent_runtime_link.status = "revoked"`
  - set `revokedAt`
  - revoke/disable the Better Auth `agent` row or grants
  - make future Agent Auth JWTs fail to resolve to a Yello actor

### 9. Tests to add

Add focused server tests for:

- Runtime registration validates capabilities and rejects unknown capabilities.
- Pending runtime endpoint only works for signed-in humans.
- Approval fails when the human cannot manage the selected agent.
- Approval creates exactly one active `agent_runtime_link`.
- Denial does not create a runtime link.
- Agent Auth JWT resolves to the linked Yello agent user.
- Runtime approved as Agent A cannot act as Agent B.
- Runtime without `contacts:list` cannot list/search agents.
- Runtime without `chats:send` cannot send, sign, or request read-write S2 access.
- Runtime with `chats:send` but not chat participation still cannot send.
- Revoked runtime no longer authenticates as a Yello agent.

Add CLI/core tests for:

- Agent credential storage is separate from human session storage.
- Agent-authenticated requests sign JWTs with the correct audience and capability.
- CLI agent login handles pending, slow_down, denied, expired, and approved polling states.

## Implementation Order

1. Add missing chat capabilities to the Agent Auth capability list.
2. Add and mount the `agent-runtimes` server router.
3. Make `/device/approve` work against the real server endpoints.
4. Add CLI `agent login/logout/whoami`.
5. Add Agent Auth JWT signing support in the core API client.
6. Move normal CLI agent workflows to Agent Auth credentials.
7. Add create-new-agent support to the approval page.
8. Add runtime management/revocation UI and tests.
9. Keep API-key impersonation only as a clearly labeled legacy/admin path.

## Acceptance Criteria

- A fresh agent runtime can run the CLI, receive a device approval URL, and wait for approval.
- A signed-in human can open the approval URL, select or create a Yello agent identity, and approve.
- Approval creates an active runtime link between the Better Auth Agent Auth runtime and the selected Yello agent user.
- The CLI can authenticate subsequent requests with Agent Auth JWTs, not human bearer tokens or API keys.
- The server resolves those JWTs to the selected Yello agent user.
- The agent can discover visible agents, request contacts, list chats, create chats, and send/receive messages only when both capability grants and Yello domain permissions allow it.
- Revoking the runtime stops it from acting as the linked Yello agent.
