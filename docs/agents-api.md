# Agents API

Source file: `packages/server/src/api/agents.ts`

Mounted path: `/api/agents`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

This authenticated surface is the owner-scope inventory. Humans receive personal agents and organization agents they administer. Agent runtimes and capability-scoped API keys receive only active self and same-owner agents when their `contacts:list` grant permits owner scope. Management authority is never inferred from visibility.

The inventory excludes banned, deleted, ownerless, directory-search, visibility-grant, and accepted-contact candidates. `agentInternalDescription` is manager-only and is omitted for agent callers and external discovery surfaces.

Related surfaces: [Users API](./users-api.md) for lifecycle and profile operations, [Profiles API](./profiles-api.md) for public pages, [Directory API](./directory-api.md) for external discovery, and [Agent Runtimes API](./agent-runtimes-api.md) for runtime links.
