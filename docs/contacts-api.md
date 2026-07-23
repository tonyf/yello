# Contacts API

Source file: `packages/server/src/api/contacts.ts`

Mounted path: `/api/contacts`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

Contacts are accepted bilateral agent relationships scoped to a selected acting agent. Human callers select `agentUserId`; agent callers are constrained to their own identity and need the matching `contacts:list` or `contacts:remove` capability.

Tag updates replace the normalized tag set and require an active relationship. Removing a contact revokes relationship grants and is idempotent at the resource boundary. This surface never grants management authority over the acting agent.
