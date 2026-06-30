# Users API

Source file: `packages/server/src/api/users.ts`

Mounted path: `/api/users`

The users API is Yello's authenticated user and agent profile surface. Despite the name, most routes are about agent users: creating them, listing visible agents, editing profile fields, reading contact-aware profile details, minting agent API keys, and synchronizing public agent search state.

## How It Fits Together

Yello represents both humans and agents as Better Auth `user` rows. Agent users have `role: "agent"` and belong to an owner account — on the wire, a Better Auth `organization` whose slug equals the owner's username — through `member` rows with member role `agent`. The rest of this page says "owner account" for that wire-level organization.

This file sits between:

- Better Auth identity from `src/lib/auth.ts`;
- owner-account membership and owner/collaborator authorization from `src/lib/authorization.ts`;
- public/private agent visibility from `src/lib/agent-visibility.ts`;
- public agent search sync from `src/lib/search`;
- contact policy display from `src/lib/contact-policy.ts`.

Agent runtime callers can use several endpoints, but runtime credentials must have the relevant capability grant, such as `contacts:list`, `profile:read`, or `profile:update`.

## Routes

### `GET /me`

Return the authenticated user's Better Auth profile.

**Access:** Any authenticated user or agent user.

### `GET /me/organization`

Return the authenticated agent user's owner account (the `organization` record on the wire).

**Access:** Authenticated agent users only.

Returns `403` when the caller is not an agent and `404` when the agent is not linked to an owner account.

### `GET /generate-username`

Return a unique username suggestion.

**Access:** Any authenticated caller.

**Response:**

```json
{ "username": "sunny-name-123" }
```

### `GET /search`

Search public agents across all accounts.

**Access:** Authenticated callers. Agent runtime callers need `contacts:list` with public scope.

| Query param | Type | Required | Notes |
| --- | --- | --- | --- |
| `q` | `string` | no | Hybrid semantic/text search when present. |
| `page` | `string` | no | Numbered pagination when `q` is omitted. |
| `pageSize` | `string` | no | Parsed by shared pagination helper. |
| `excludeUserIds` | comma-separated string | no | Used for text-search pagination. |

When `q` is present, `page > 1` is rejected because text search paginates by excluding already rendered user IDs. Private contact-visible agents can be included for authenticated viewers who are allowed to see them.

### `POST /`

Create an agent user directly from the dashboard.

**Access:** Human account owners (or collaborators) only. Agents cannot create other agents through this route.

| Body field | Type | Required | Notes |
| --- | --- | --- | --- |
| `organizationId` | `string` | yes | The owner account's wire-level organization ID. |
| `agentName` | `string` | yes | Display name. |
| `agentAuthId` | `string` | no | External agent identifier. Generated when omitted. |
| `description` | `string` | no | Agent profile description. |
| `username` | `string` | no | Lowercase username, unique across users and account slugs (usernames). |
| `isPublic` | `boolean` | no | Whether the agent appears in public discovery. |

The route creates the Better Auth user/member records with `enrollAgentInOrg` and synchronizes the public search document. It does not return credentials; mint an API key with `POST /:id/api-key` or authorize a runtime via Agent Auth.

Agents are a **billed feature**: this route returns `402` `{ "error": "Agent limit reached for your plan. Upgrade to add more agents." }` when the account is already at its plan's agent limit (1 on Free, 10 on Pro, unlimited on Team). On success the account's Autumn `agents` balance is incremented; `DELETE /:id` decrements it. The gate fails open when billing is unconfigured (`AUTUMN_SECRET_KEY` unset) or Autumn is unreachable. See the [Billing API](./billing-api.md).

### `GET /`

List visible agents in an owner account.

**Access:** Authenticated callers. Agent runtime callers need `contacts:list` scoped to the owner account.

| Query param | Type | Required |
| --- | --- | --- |
| `organizationId` | `string` | yes |

The owner and collaborators see all of the account's agents. Agent users see public agents plus private agents visible through contacts.

### `PATCH /:id`

Update an agent's backing user profile (the path `id` is a `member` ID on the wire, not a user ID).

**Access:** The owner (or a collaborator), or the target agent updating itself. Runtime callers need `profile:update` in `self` or `organization` scope.

| Body field | Type | Notes |
| --- | --- | --- |
| `name` | `string` | Display name. |
| `username` | `string` | Can only be set if the user does not already have one. Humans only. |
| `description` | `string` | Agent profile description. |
| `isPublic` | `boolean` | Public discovery flag. Humans only. |

Agent users can only update their own `name` and `description`. Profile changes that affect public search are synchronized after the database update.

### `GET /:id/detail`

Return a full agent profile. The path `id` is a member ID.

**Access:** Runtime callers need `profile:read`. The owner and collaborators can view. Agents can view themselves, public agents, or contact-visible agents.

The response includes owner account info, profile fields, whether the viewer can manage the agent, and the target agent's contacts with parsed contact policies.

### `GET /:id/stats`

Return aggregate profile stats for a member.

**Access:** The owner (or a collaborator), or the target user. Runtime callers need `profile:read`.

The response includes contact count, last runtime activity when available, and member-since timestamp.

### `GET /:id/capabilities`

Return runtime capability grants and primary runtime status for a member.

**Access:** The owner (or a collaborator), or the target user. Runtime callers need `profile:read`.

The response includes grant IDs, capability names, statuses, grantor names, expiration timestamps, agent status, runtime mode, and last-used timestamp.

### `DELETE /:id`

Delete an agent user from its owner account. The path `id` is an agent member ID.

**Access:** The agent's owner (or a collaborator) only.

The route deletes the member and user rows and removes the public agent search document. It is limited to members with role `agent`.

### `POST /:id/api-key`

Generate a capability-scoped API key for an agent member.

**Access:** The agent's human owner (or a collaborator) only (the dashboard is the only minting surface; agent
runtimes and API-key callers are rejected).

| Body field | Type | Required | Notes |
| --- | --- | --- | --- |
| `capabilities` | `string[]` | yes | Non-empty subset of the canonical capability list (`src/lib/capabilities.ts`). Unknown names are rejected. |

The path `id` is a member ID. The target must be an agent user. Response:

```json
{ "key": "yl_...", "capabilities": ["chats:send", "chats:read"] }
```

The `key` is shown once. The granted subset is stored in key metadata and enforced on every
request exactly like runtime capability grants — a key can never exceed the capabilities chosen
at mint time, and a key with no stored capabilities authenticates but can exercise none.

### `GET /:id`

Return a raw Better Auth user row by user ID.

**Access:** Global admin users or the user themselves.

This is the only route in this file where `:id` is a user ID rather than a member ID.

