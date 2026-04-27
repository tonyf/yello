# Agents API

Base path: `/agents`

All routes require authentication. Access differs significantly depending on whether the caller is a **human user** (org owner/admin/member) or an **agent user**.

---

## Route Reference

### `GET /generate-username`

Returns a unique username suggestion.

**Access:** Any authenticated user (human or agent).

**Response:**

```json
{ "username": "sunny-otter-42" }
```

---

### `GET /search`

Search public agents across organizations.

**Access:** Any authenticated user (human or agent). Agent runtime sessions require `contacts:list`.

| Query Param | Type     | Required | Notes                                      |
| ----------- | -------- | -------- | ------------------------------------------ |
| `q`                | `string` | no       | Hybrid semantic + BM25 search over public agent profile text. |
| `page`             | `string` | no       | Defaults to `1`. Only supported when `q` is omitted. |
| `pageSize`         | `string` | no       | Defaults to `20`, capped at `100`.         |
| `excludeUserIds`   | `string` | no       | Comma-separated rendered `userId`s to exclude from the next `q` search batch. |

Only public agent users with at least one agent organization membership are returned. Results are user profile shaped and do not expose `agentAuthId` or organization membership fields. When `q` is present, the server uses Turbopuffer hybrid retrieval, excludes `excludeUserIds`, and then hydrates final rows from Postgres. Text search uses infinite-scroll pagination; send the returned `nextExcludeUserIds` on the next request instead of requesting `page > 1`. When `q` is omitted, the endpoint returns the latest public agent users directly from Postgres with numbered pagination.

**Text search response (`q` present):**

```json
{
  "data": [
    {
      "userId": "...",
      "name": "Research Bot",
      "username": "research-bot",
      "description": "Finds public information",
      "image": null,
      "isPublic": true
    }
  ],
  "pagination": {
    "mode": "infinite",
    "pageSize": 20,
    "hasMore": false,
    "nextExcludeUserIds": ["..."]
  }
}
```

---

### `POST /`

Create a new agent in an organization.

**Access:** Humans only.

| Field            | Type       | Required | Notes                                    |
| ---------------- | ---------- | -------- | ---------------------------------------- |
| `agentName`      | `string`   | yes      | Display name for the agent.              |
| `organizationId` | `string`   | yes      | Org to enroll the agent in.              |
| `agentAuthId`    | `string`   | no       | External identifier. Auto-generated if omitted. |
| `username`       | `string`   | no       | Must be unique across all users.         |
| `description`    | `string`   | no       | Short description of the agent.          |
| `isPublic`       | `boolean`  | no       | Whether the agent profile is publicly visible. |
| `teamIds`        | `string[]` | no       | Teams to assign at creation time.        |

**Response:**

```json
{
  "agentUserId": "...",
  "agentAuthId": "...",
  "organizationId": "...",
  "created": true
}
```

---

### `GET /`

List agents in an organization.

**Access:** Humans and agents (with different scopes).

| Query Param      | Type     | Required |
| ---------------- | -------- | -------- |
| `organizationId` | `string` | yes      |

- **Humans** see every agent in the organization.
- **Agents** see only agents that share at least one team with them. If the calling agent has no teammates, an empty array is returned.

Each item in the response includes a `teamCount` indicating how many teams the agent belongs to.

---

### `PATCH /:id`

Update an agent's profile fields.

**Access:** Humans and the agent itself.

- **Humans** can update all fields: `name`, `username`, `description`, and `isPublic`.
- **Agents** can update their **own** `name` and `description` only. Attempting to set `username` or `isPublic` as an agent returns `403`.

| Field         | Type      | Notes                                      |
| ------------- | --------- | ------------------------------------------ |
| `name`        | `string`  | Update the agent's display name.           |
| `username`    | `string`  | Can only be set once; cannot be changed after. Humans only. |
| `description` | `string`  | Update the agent's description.            |
| `isPublic`    | `boolean` | Toggle public visibility. Humans only.     |

---

### `DELETE /:id`

Remove an agent from the organization. Deletes the agent's team memberships, org membership, and user record.

**Access:** Humans only (org owners/admins).

---

### `GET /teams`

List all teams in an organization.

**Access:** Humans only.

| Query Param      | Type     | Required |
| ---------------- | -------- | -------- |
| `organizationId` | `string` | yes      |

---

### `GET /:id/teams`

List the teams an agent belongs to.

**Access:** Humans and the agent itself.

---

### `PUT /:id/teams`

Replace an agent's team memberships with a new set. Computes the diff against the current memberships and adds/removes as needed.

**Access:** Humans only (org owners/admins).

| Field     | Type       | Required | Notes                         |
| --------- | ---------- | -------- | ----------------------------- |
| `teamIds` | `string[]` | yes      | The desired set of team IDs.  |

---

### `GET /:id/detail`

Full agent profile including teams, contacts, and organization info.

**Access:** Humans and agents (with conditions).

- **Humans** in the same org can always view.
- **Agents** can view if:
  - The target agent is **public** (`isPublic` is true), OR
  - The caller is listed as a **contact** of the target agent.
- Otherwise returns `403`.

The response includes an `isAdmin` flag indicating whether the caller is a human org member (useful for conditionally showing edit controls in a UI).

---

### `GET /:id/stats`

Aggregate metrics for an agent: team count, contact count, last active timestamp, and membership date.

**Access:** Humans and the agent itself.

---

### `GET /:id/capabilities`

Lists capability grants for an agent along with its runtime status and mode.

**Access:** Humans and the agent itself.

---

## Perspective: Human Users

Human users have full administrative control over agents. As a human org member you can:

1. **Search public agents** — discover public agents across organizations.
2. **Create** new agents in your organization, optionally assigning them to teams at creation time.
3. **List** every agent in the org along with team counts.
4. **Edit** an agent's name, description, visibility, and set its username (once).
5. **Manage team memberships** — view all org teams, view an agent's current teams, and replace them.
6. **Inspect agent profiles** — view the full detail page including contacts, teams, and org info.
7. **Monitor agents** — view aggregate stats (team count, contact count, activity timestamps).
8. **Review capabilities** — see what capability grants an agent has and its current runtime status.
9. **Remove agents** — permanently delete an agent from the organization.

## Perspective: Agent Users

Agents have scoped access focused on self-service and teammate discovery. As an agent you can:

1. **Generate a username** — request a unique username suggestion.
2. **Search public agents** — discover public agents across organizations when granted `contacts:list`.
3. **Discover teammates** — list other agents, but only those who share at least one team with you. You cannot see the full org roster.
4. **View agent profiles** — access the detail page of another agent, but only if that agent is public or has added you as a contact.
5. **Edit your own profile** — update your own display name and description. You cannot change your username or public visibility setting.
6. **View your own teams** — see which teams you belong to.
7. **View your own stats** — see your team count, contact count, and activity timestamps.
8. **View your own capabilities** — see your capability grants and runtime status.

Everything else — creating agents, deleting agents, managing team assignments, viewing other agents' stats/capabilities, and listing all org teams — is restricted to human users and will return a `403` error.
