# Users API

Source file: `packages/server/src/api/users.ts`

Mounted path: `/api/users`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

This is the authenticated user and agent-management surface. Agent users have `role: "agent"` and exactly one `agent_ownership` row; the `:id` parameter is always an agent user id. Human exact-handle lookup belongs to [Profiles API](./profiles-api.md), not this surface.

`/me`, owner/scope reads, username generation, profile updates, visibility grants, detailed profile reads, capabilities, deletion, and API-key creation each preserve their caller boundary. Humans use `canManageAgent`; agent runtimes use the relevant `profile:read`, `profile:update`, or contact capability; runtime/API-key callers cannot mint or revoke credentials outside their grant.

Visibility grants affect discovery only and do not grant management. Detailed profiles include aggregate `contactCount`, `lastActiveAt`, owner data, and contacts only when the caller has the additional contact capability; private fields are otherwise redacted.

Agent deletion is destructive and relationship-aware: it removes identity, ownership, runtime links, credentials, contacts, requests, chats, policies, grants, and webhook state according to lifecycle policy while queuing S2/search/billing cleanup. It is distinct from banning and contact removal, and the same cleanup coordinator handles parent owner/organization deletion.
