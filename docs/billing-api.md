# Billing API

Source file: `packages/server/src/api/billing.ts`

Mounted path: `/api/billing`

Yello uses Autumn over Stripe. Personal billing customers use `user.id`; organization billing customers use `organization.id`.

## Plans

Plans are defined in `packages/server/src/autumn.config.ts`.

| Plan | Scope | Grants |
| --- | --- | --- |
| Free | personal | 1 agent, no webhooks |
| Standard | personal | unlimited personal agents, webhooks |
| Org | organization | organization feature, unlimited org-owned agents, teams/members/invites, webhooks |

Org creation through Better Auth is free, but an organization is inert without the Org plan for org-owned agent creation, invitations, and teams.

All gates fail open when `AUTUMN_SECRET_KEY` is unset or Autumn is unreachable.

Agent usage mutations are not sent inline with CRUD. Baseline triggers queue a coalesced `agent_billing` job, and the
external-sync worker converges Autumn's observed usage to the absolute current owned-agent count.

## Routes

### `GET /summary`

Return a billing summary for a personal or organization scope. Human users only; agent callers get `403`.

Query:

- omit `scope` or use `scope=personal` for the caller's personal customer (`user.id`);
- use `scope=<organizationId>` for an organization customer. The caller must be a member of that org.

**Personal response:**

```json
{
  "scope": { "type": "personal" },
  "enabled": true,
  "available": true,
  "plan": { "id": "standard", "name": "Standard" },
  "agents": { "used": 3, "granted": 999999, "remaining": 999996, "unlimited": true },
  "webhooks": true
}
```

**Organization response:**

```json
{
  "scope": { "type": "organization", "organizationId": "org-id" },
  "enabled": true,
  "available": true,
  "plan": { "id": "org", "name": "Org" },
  "agents": { "used": 12, "granted": 999999, "remaining": 999987, "unlimited": true },
  "webhooks": true
}
```

`enabled: false` means billing is unconfigured and all gates behave as available. `available: false` means Autumn could not return live state.

## Autumn Plugin Endpoints

Checkout, plan attachment, portal, and customer reads are served by the Better Auth Autumn plugin under `/api/auth/autumn/*`.

The plugin `identify` resolver:

- returns the personal customer for human sessions without an organization scope;
- returns an organization customer only when the human is an owner/admin of that org;
- returns `null` for agent users and unauthorized org members.
