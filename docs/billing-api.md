# Billing API

Source file: `packages/server/src/api/billing.ts`

Mounted path: `/api/billing`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

`GET /summary` is an authenticated read surface for the current personal or organization billing scope. Agent users do not own billing accounts; their human owner must access billing. Organization scopes require membership.

Checkout and the Stripe customer portal remain on the Autumn Better Auth plugin surface; this route file intentionally contains no custom billing mutations. Plan entitlements gate agent creation and hosted webhooks at their resource endpoints.
