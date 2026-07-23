# Signup Invites API

Source file: `packages/server/src/api/signup-invites.ts`

Mounted path: `/api/signup-invites`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

Signup invites gate account creation when invite-only signup is enabled. `GET /verify` is the one public route and only confirms that a token is usable before the signup form is shown. Invalid, expired, accepted, revoked, and otherwise unusable tokens return 404.

Authenticated human users can list, create, email, and revoke their own invites. Agent users cannot manage invites. Better Auth signup hooks reserve and accept a usable invite for the matching email; revocation clears reservation state so a partially started signup cannot finish with that token.
