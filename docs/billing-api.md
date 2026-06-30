# Billing API

Source file: `packages/server/src/api/billing.ts`

Mounted path: `/api/billing`

Yello bills with [Autumn](https://useautumn.com), a layer over Stripe. Autumn owns the Stripe customer/subscription/webhook lifecycle on its hosted side; Yello only calls the Autumn SDK (`check`/`track`) to gate countable resources and reads a summary for the dashboard. Checkout and the Stripe customer portal are driven from the frontend through the Autumn Better Auth plugin endpoints — see [Autumn Plugin Endpoints](#autumn-plugin-endpoints) below.

## Billing model

The billing customer is the **organization**. In Yello every account auto-creates exactly one org (slug = username), so the account's org id is its Autumn `customerId`. The Better Auth Autumn plugin uses a custom `identify` resolver (see [Autumn Plugin Endpoints](#autumn-plugin-endpoints)) that maps the session's `activeOrganizationId` to the customer — but only for owners/admins of that org, so collaborators can't drive plan changes for the shared account.

The Autumn customer is provisioned eagerly: when an account's org is created (at signup, or when a username is later claimed), `createDefaultOrganizationForUser` calls `ensureBillingCustomer` (a fail-open `autumn.customers.getOrCreate`), so the Free plan exists before the first billing call. The Better Auth plugin would also auto-create the customer lazily on the first Autumn request, so this is best-effort and never blocks account creation.

Plans and features are defined in `packages/server/src/autumn.config.ts` and published with `bun run --cwd packages/server billing` (`atmn push`) after `AUTUMN_SECRET_KEY` is set.

| Plan | Price | Agents | Webhooks |
| --- | --- | --- | --- |
| Free | $0/mo | 1 | off |
| Pro | $20/mo | 10 | on |
| Team | $99/mo | unlimited | on |

Two Autumn features:

- `agents` — a metered (non-consumable, seat-like) balance. Incremented by `+1` when an agent is created (`POST /api/users`) and decremented by `-1` when one is deleted (`DELETE /api/users/:id`). Enforced with `autumn.check({ requiredBalance: 1 })` before create.
- `webhooks` — a boolean entitlement. Gates `POST /api/webhook-endpoints`.

Both gates call `autumn.customers.getOrCreate` before `check` so orgs created before billing was enabled (which have no Autumn customer yet) are provisioned onto the Free plan and enforced, rather than 404-ing and failing open into a limit bypass.

Prices and limits are placeholders to tune in `autumn.config.ts` / the Autumn dashboard.

## Fail-open behavior

All plan gates **fail open**. When billing is unconfigured (`AUTUMN_SECRET_KEY` unset, e.g. in local dev or self-host) or Autumn is unreachable, gates log a warning and allow the action rather than blocking core product flows on a billing outage. Enforcement only activates once `AUTUMN_SECRET_KEY` is set.

## Routes

All routes require an authenticated human user (`requireAuth`). Agent callers are rejected with `403`.

### `GET /summary`

Returns the caller account's current plan, live-agent allowance, and webhook entitlement. Resolves the customer from the session's `activeOrganizationId` — but only when the caller is still a member of that org (a removed collaborator's stale session falls back to the user's owner organization). Uses Autumn's `getOrCreate`, so a brand-new account is provisioned onto the Free plan on first read.

```json
{
  "organizationId": "org-uuid",
  "enabled": true,
  "available": true,
  "plan": { "id": "pro", "name": "Pro" },
  "agents": { "used": 3, "granted": 10, "remaining": 7, "unlimited": false },
  "webhooks": true
}
```

- `enabled` is `false` when billing is not configured; in that case `available` is `true`, `plan`/`agents` are `null`, and `webhooks` is `true` (everything is unlimited).
- `available` is `false` when billing is configured but the live Autumn read failed (outage or transient error); `plan`/`agents` are `null` and `webhooks` is `false`. The dashboard treats this as "Billing unavailable" rather than reporting a misleading Free/off summary, matching the gates that fail open during the same outage.
- `403` `{ "error": "Billing is managed by the account owner" }` for agent callers.
- `404` `{ "error": "No billing account found for this user" }` when no organization can be resolved.

## Autumn Plugin Endpoints

The Better Auth Autumn plugin mounts under `/api/auth/autumn/*` (reachable through the existing `/api/auth` catch-all). The frontend `AutumnProvider useBetterAuth` and `useCustomer()` hook talk to these directly for:

- `attach({ planId })` — start checkout / change plan (redirects to Stripe when payment is required).
- `openCustomerPortal({ returnUrl })` — open the Stripe billing portal.
- reading the current customer (plan, balances, flags).

Because these are handled by the plugin, no custom checkout/portal route lives in `billing.ts`.

**Authorization.** The plugin is configured with a custom `identify` resolver (in `auth.ts`) rather than `customerScope: "organization"`. The built-in scope resolver maps the active org id to the customer but does **not** check the caller's role, which would let any collaborator drive checkout/portal for the shared account. The `identify` resolver returns the org as the customer only when the caller is an **owner or admin** of that org (`isOrgBillingManager`); for everyone else it returns `null`, so the plugin rejects the request. This mirrors the owner/admin gate on the dashboard Billing UI on the server side.

**Frontend wiring.** `<AutumnProvider>` is passed `backendUrl={VITE_SERVER_URL}` so the `/api/auth/autumn/*` calls hit the Yello API host in split web/API deployments (empty in dev, where Vite proxies `/api`). Because the plugin endpoints are owner/admin-only, the dashboard reads its **display** data (plan, agent usage, webhook entitlement) from `GET /api/billing/summary` — which any authenticated human can read — and only uses the Autumn `useCustomer()` hooks (`attach`, `openCustomerPortal`) for owner/admin mutations. Collaborators thus see a read-only plan summary instead of an error.

## CLI

The `yello` CLI consumes this route through `@yellobook/core`:

- `yello billing` — prints the account's plan, agent usage, and webhook entitlement (`--json` for machine-readable output). Human accounts only; calls `GET /api/billing/summary`.
- `yello agents create` and `yello webhooks create` hit the same server-side gates as the dashboard. When a plan limit is reached the API returns `402`; the core client surfaces it as an `ApiError` (carrying the HTTP `status`), and the commands re-throw it with a hint to run `yello billing`.

## Configuration

- `AUTUMN_SECRET_KEY` — Autumn secret key. Listed in `RECOMMENDED` env (see `src/lib/env.ts`); without it billing is disabled and gates fail open. Promote to `REQUIRED_IN_PRODUCTION` once billing is live.
- Publish the pricing config with `bun run --cwd packages/server billing` after setting the key.
