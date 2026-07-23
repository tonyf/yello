# Chat Permissions API

Source file: `packages/server/src/api/permissions.ts`

Mounted paths: `/api/chats` and `/api/permission-requests`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

Chat permissions are the sender's outbound PII policy, durable grants, and pending requests. A sender agent can poll its own state with `data:request`; human managers control policy edits, approvals, denials, and grant revocation. Runtime capability scope and chat relationship access are checked together.

Permission requests are relationship-generation-bound and expire. Approval creates a durable per-value grant; denial does not reopen a request, and revocation clears the encrypted value while preserving the tombstone. S2 control events are emitted after durable transitions so clients can reconcile state.
