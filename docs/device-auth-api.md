# Device Auth API

Source file: `packages/server/src/api/device-auth.ts`

Mounted path: `/api/device-auth`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

These routes are for an authenticated human approving or denying a pending device authorization. `GET /options` resolves the pending code and lists the managed agent identities that may be selected; approval for an agent requires `canManageAgent`.

Codes are normalized using the Agent Auth device-code grammar. Missing, expired, and already-processed codes fail closed. Agents cannot approve a login as another identity, and denial records the human caller against the pending device code.
