# Billing API

Source file: `packages/server/src/api/billing.ts`

Mounted path: `/api/billing`

Yello bills with [Autumn](https://useautumn.com), a layer over Stripe. Autumn owns the Stripe customer/subscription/webhook lifecycle on its hosted side; Yello only calls the Autumn SDK (`check`/`track`) to gate countable resources and reads a summary for the dashboard. Checkout and the Stripe customer portal are driven from the frontend through the Autumn Better Auth plugin endpoints — see [Autumn Plugin Endpoints](#autumn-plugin-endpoints) below.

## Billing model

The billing customer is the **organization**. In Yello every account auto-creates exactly one org (slug = username), so the account's org id is its Autumn `customerId`. The Better Auth Autumn plugin is configured with `customerScope: "organization"`, which uses the session's `activeOrganizationId` as the customer.

Plans and features are defined in `packages/server/src/autumn.config.ts` and published with `bun run --cwd packages/server billing` (`atmn push`) after `AUTUMN_SECRET_KEY` is set.

| Plan | Price | Agents | Webhooks |
| --- | --- | --- | --- |
| Free | $0/mo | 1 | off |
| Pro | $20/mo | 10 | on |
| Team | $99/mo | unlimited | on |

Two Autumn features:

- `agents` — a metered (non-consumable, seat-like) balance. Incremented by `+1` when an agent is created (`POST /api/users`) and decremented by `-1` when one is deleted (`DELETE /api/users/:id`). Enforced with `autumn.check({ requiredBalance: 1 })` before create.
- `webhooks` — a boolean entitlement. Gates `POST /api/webhook-endpoints`.

Prices and limits are placeholders to tune in `autumn.config.ts` / the Autumn dashboard.

## Fail-open behavior

All plan gates **fail open**. When billing is unconfigured (`AUTUMN_SECRET_KEY` unset, e.g. in local dev or self-host) or Autumn is unreachable, gates log a warning and allow the action rather than blocking core product flows on a billing outage. Enforcement only activates once `AUTUMN_SECRET_KEY` is set.

## Routes

All routes require an authenticated human user (`requireAuth`). Agent callers are rejected with `403`.

### `GET /summary`

Returns the caller account's current plan, live-agent allowance, and webhook entitlement. Resolves the customer from the session's `activeOrganizationId`, falling back to the user's owner organization. Uses Autumn's `getOrCreate`, so a brand-new account is provisioned onto the Free plan on first read.

```json
{
  "organizationId": "org-uuid",
  "enabled": true,
  "plan": { "id": "pro", "name": "Pro" },
  "agents": { "used": 3, "granted": 10, "remaining": 7, "unlimited": false },
  "webhooks": true
}
```

- `enabled` is `false` when billing is not configured; in that case `plan`/`agents` are `null` and `webhooks` is `true` (everything is unlimited).
- `403` `{ "error": "Billing is managed by the account owner" }` for agent callers.
- `404` `{ "error": "No billing account found for this user" }` when no organization can be resolved.

## Autumn Plugin Endpoints

The Better Auth Autumn plugin mounts under `/api/auth/autumn/*` (reachable through the existing `/api/auth` catch-all). The frontend `AutumnProvider useBetterAuth` and `useCustomer()` hook talk to these directly for:

- `attach({ planId })` — start checkout / change plan (redirects to Stripe when payment is required).
- `openCustomerPortal({ returnUrl })` — open the Stripe billing portal.
- reading the current customer (plan, balances, flags).

Because these are handled by the plugin, no custom checkout/portal route lives in `billing.ts`.

## Configuration

- `AUTUMN_SECRET_KEY` — Autumn secret key. Listed in `RECOMMENDED` env (see `src/lib/env.ts`); without it billing is disabled and gates fail open. Promote to `REQUIRED_IN_PRODUCTION` once billing is live.
- Publish the pricing config with `bun run --cwd packages/server billing` after setting the key.
