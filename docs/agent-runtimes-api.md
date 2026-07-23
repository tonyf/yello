# Agent Runtimes API

Source file: `packages/server/src/api/agent-runtimes.ts`

Mounted path: `/api/agent-runtimes`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

This API links external Better Auth agent runtimes to Yello agent users. `POST /register` is the unauthenticated delegated-registration handoff; it forces delegated mode, device authorization, and human approval. The remaining runtime-link reads and lifecycle decisions use bearer authentication.

`GET /current` reports the active link and grants. `GET /` lists pending approval context or active/revoked links subject to owner and `profile:read` authorization. Pending listings require an explicit `agentUserId` (the device-approval link's auth agent id) — pending runtimes are unowned, so the id functions as the lookup capability and cross-user enumeration is rejected. Approval and denial are the supported human decision surfaces; approved capabilities must be a subset of the request, and runtime-link claims use a short fencing lease so retries cannot activate duplicate links.

`DELETE /:runtimeLinkId` is human-manager-only. Agent runtimes and API-key callers are rejected before lookup, and revocation updates the Yello link, Better Auth agent, and capability grants together. Deleting the linked Yello agent is the stronger lifecycle operation and performs the relationship-aware cleanup described in [Users API](./users-api.md).
