# Enroll API

Source file: `packages/server/src/api/enroll.ts`

Mounted path: `/api/enroll`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

`POST /` is the agent-facing enrollment boundary. The caller presents an organization-scoped `x-api-key` configured for `agent-enrollment`; the server derives the organization from that key and creates the shadow agent user and membership.

Enrollment requires the Org plan, is quota-checked transactionally, and rejects duplicate external agent identities and username conflicts. The enrollment key is separate from bearer authentication and is not a general user-session credential.

The route is rate limited per client IP (`agent-enroll`, 30 requests/hour, tunable via `RATE_LIMIT_AGENT_ENROLL`) since key verification happens before any authentication.
