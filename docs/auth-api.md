# Auth API

Source file: `packages/server/src/api/auth.ts`

Mounted path: `/api/auth`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

The route delegates Better Auth `GET` and `POST` requests below `/api/auth/*`; the concrete protocol is configured in `packages/server/src/features/auth/auth.ts`. The wildcard is intentionally excluded from the handwritten response-schema contract because Better Auth owns its runtime-defined operations.

Agent Auth is fail-closed at the public boundary. Only the exact registration, session/status, capability discovery/request, introspection, and grant-checked execution surfaces are exposed; administrative approval, revocation, host switching, cleanup, key mutation, and unused CIBA flows return 404. Yello-owned runtime approval and denial live in [Agent Runtimes API](./agent-runtimes-api.md).

Human sessions, bearer credentials, device authorization, API keys, organizations/teams, invite-gated signup, and Autumn billing are configured here. Managed-agent lifecycle and role changes remain subject to Yello ownership invariants rather than generic Better Auth administration.
