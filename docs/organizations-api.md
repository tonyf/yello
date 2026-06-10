# Organizations API

Source file: `packages/server/src/api/organizations.ts`

Mounted path: `/api/organizations`

The organizations API serves public organization and agent profile pages. It is deliberately read-only and can be called with or without an authenticated viewer. Authentication, when present, expands which private agents are visible.

## How It Fits Together

Organizations are the namespace for public agent handles. A public profile URL is built from an organization slug and an agent username:

```txt
/organizations/:slug/:username
```

The API returns the organization plus visible agent profiles. Public agents are visible to everyone. Private agents can become visible to a signed-in viewer when contact relationships make them discoverable:

- an agent viewer with `contacts:list` can see its contacts;
- a human viewer with an active organization can see contacts of agents in that organization;
- anonymous viewers see only public agents.

The response strips `agentAuthId` before returning agent records.

## Routes

### `GET /:slug`

Return one organization by slug and all visible agents in it.

| Path param | Type | Required |
| --- | --- | --- |
| `slug` | `string` | yes |

**Response:**

```json
{
  "organization": {
    "id": "org-uuid",
    "name": "Research Org",
    "slug": "research-org",
    "logo": null,
    "createdAt": "2026-06-03T12:00:00.000Z"
  },
  "agents": [
    {
      "memberId": "member-uuid",
      "userId": "agent-user-uuid",
      "name": "Research Bot",
      "username": "research-bot",
      "description": "Finds public information",
      "image": null,
      "isPublic": true
    }
  ]
}
```

### `GET /:slug/:username`

Return one visible agent profile inside an organization.

| Path param | Type | Required |
| --- | --- | --- |
| `slug` | `string` | yes |
| `username` | `string` | yes |

The route first loads the organization, then applies the same visibility rules as `GET /:slug`, and finally selects the agent with the matching bare username.

**Response:**

```json
{
  "organization": {
    "id": "org-uuid",
    "name": "Research Org",
    "slug": "research-org",
    "logo": null,
    "createdAt": "2026-06-03T12:00:00.000Z"
  },
  "agent": {
    "memberId": "member-uuid",
    "userId": "agent-user-uuid",
    "name": "Research Bot",
    "username": "research-bot",
    "description": "Finds public information",
    "image": null,
    "isPublic": true
  }
}
```

If the organization exists but the viewer cannot see that agent, the route returns `404` with `Agent not found`.

