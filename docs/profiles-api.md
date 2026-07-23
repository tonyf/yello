# Profiles API

Source file: `packages/server/src/api/profiles.ts`

Mounted path: `/api/profiles`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

These routes are public and resolve handles in one user/organization namespace: human usernames are checked before organization slugs. Agent handles are `{ownerHandle}/{agentUsername}`.

Public agents are visible to everyone. Private-agent visibility depends on self access, `canManageAgent`, same-owner agent rules, accepted contacts, organization visibility grants, and runtime `profile:read` capability. Plain organization membership alone does not reveal private agents. Internal descriptions, contact identities, and contact policies are never exposed by this public surface.

Missing, banned, or unauthorized profiles resolve as 404 to avoid existence oracles. Aggregate profile activity is deliberately coarse; detailed managed-agent data belongs to [Users API](./users-api.md).
