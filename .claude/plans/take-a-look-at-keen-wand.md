# Add billing to Yello (Autumn.js + Stripe)

## Context

Yello has no billing today (grep for `stripe|autumn|billing|subscription` across the repo returns nothing). We want to monetize via **plan tiers with feature gates**, modeled on the `double-descent` integration which uses **Autumn.js** (a billing layer over Stripe). Autumn handles the Stripe customer/subscription/webhook lifecycle on its hosted side; our app only calls the Autumn SDK (`check`/`track`/`attach`) and renders Autumn's React components.

The integration maps almost 1:1 onto double-descent because both apps are Bun + Hono + Better Auth with the **organization plugin**, and both bill the **organization** as the customer. In Yello every human account auto-creates exactly one org (slug = username, the human is the `owner` member, agents are `agent` members) — that org is the natural billing customer ("account" in product language, "organization" on the wire).

**Billing model (decided):** Free / Pro / Team plans that gate countable resources. Primary lever is **number of agents**; secondary gate is **webhook endpoints**. Enforcement is `autumn.check()` before create + `autumn.track()` deltas to keep the balance in sync — no usage-metering cron needed. Prices below are placeholders for Tony to set in `autumn.config.ts` / the Autumn dashboard.

## Pricing model (placeholder — tune amounts)

| Plan | Price | Agents included | Webhooks |
|------|-------|-----------------|----------|
| Free | $0/mo | 1 | off |
| Pro  | $X/mo | 10 | on |
| Team | $Y/mo | unlimited | on |

Two Autumn features: `agents` (continuous-use / balance feature — count of live agents, incremented on create and decremented on delete) and `webhooks` (boolean entitlement). Defined in code and pushed with `bunx atmn push`.

## Dependencies

- `packages/server`: add `autumn-js` (dependency) + `atmn` (devDependency).
- `packages/web`: add `autumn-js` (dependency).
- Use the same versions as double-descent (`autumn-js ^1.2.17`, `atmn ^1.1.8`) unless newer is current. Install with `bun install` (repo is a Bun workspace — the web explore's "pnpm" note is wrong; root uses Bun).

## Server changes (`packages/server`)

### 1. Autumn SDK client — `src/lib/billing.ts` (new)
Mirror `double-descent/server/src/lib/billing.ts`:
```ts
import { Autumn } from "autumn-js";
export const autumn = new Autumn({ secretKey: getAutumnSecretKey() });
```
Read the secret behind a throwing getter (the `getResend()` pattern in `src/lib/email.tsx`). Add helpers used by routes:
- `resolveBillingCustomerId(userId)` → the caller's owner org id (reuse the `member`→`organization` join from `users.ts:/me/organization`, but with `member.role = "owner"`).
- `canAddAgent(orgId)` → `autumn.check({ customerId: orgId, featureId: "agents", requiredBalance: 1 })`.
- `trackAgentDelta(orgId, delta)` → `autumn.track({ customerId: orgId, featureId: "agents", value: delta })`.
- `hasWebhooks(orgId)` → `autumn.check({ customerId: orgId, featureId: "webhooks" })`.
All wrapped so an Autumn outage **fails open** (log + allow) rather than blocking core messaging — confirm this preference with Tony; default in plan is fail-open for gates.

### 2. Better Auth Autumn plugin — `src/lib/auth.ts`
Add to the `plugins: [...]` array (around line 787, after `organization(...)`):
```ts
import { autumn } from "autumn-js/better-auth";
// ...
autumn({
  identify: ({ session, organization }) => {
    const orgId = session?.session.activeOrganizationId;
    if (!orgId || !organization || organization.id !== orgId) return null;
    return { customerId: orgId, customerData: { name: organization.name } };
  },
}),
```
This exposes `/api/auth/autumn/*` (already reachable via the existing `auth.ts` catch-all in `src/api/auth.ts`) so the frontend `AutumnProvider useBetterAuth` works with no extra route.

### 3. Pricing config — `src/autumn.config.ts` (new)
Define the two features + three plans with `atmn` helpers (`feature`, `plan`, `item`), following `double-descent/server/src/autumn.config.ts`. Add script `"billing": "bunx atmn push"` to `packages/server/package.json`. Pushed manually after `AUTUMN_SECRET_KEY` is set.

### 4. Enforcement in existing routes
- **Agent create** — `src/api/users.ts` POST `/` (line 147): after the `requireHumanUser` check and before `enrollAgentInOrg`, call `canAddAgent(body.organizationId)`; return `402` `{ error: "Agent limit reached for your plan" }` when not allowed. On success, `trackAgentDelta(orgId, +1)`.
- **Agent delete** — `src/api/users.ts` DELETE `/:id` (line 627): after successful removal, `trackAgentDelta(orgId, -1)`.
- **Webhook endpoint create** — `src/api/webhook-endpoints.ts` POST `/` (line 81): gate with `hasWebhooks(orgId)` → `402` when off.

### 5. Billing API route — `src/api/billing.ts` (new) + mount in `src/api/index.ts`
Small `Hono<{ Variables: AuthenticatedAuthType }>` with `.use("*", requireAuth)`, exposing read endpoints the dashboard needs beyond the Autumn plugin (follow the `webhook-endpoints.ts` route pattern — valibot schemas in `src/schemas/billing.ts`, `sValidator` + `validationHook`):
- `GET /summary` → `autumn.customers.getOrCreate({ customerId: orgId })` (current plan + agent balance).
Add `.route("/billing", billing)` in `src/api/index.ts` (it auto-appears in `/api/openapi`). Attach (checkout) and customer-portal go through the Autumn plugin endpoints from the frontend, so no custom attach route is required.

### 6. Env validation — `src/lib/env.ts`
Add `AUTUMN_SECRET_KEY` to `RECOMMENDED` (so dev still boots without billing) and document it. Promote to `REQUIRED_IN_PRODUCTION` once billing is live.

## Web changes (`packages/web`)

### 7. Provider — `src/routes/__root.tsx`
Wrap the tree (inside `QueryClientProvider`, around the `ThemeProvider`) with `<AutumnProvider useBetterAuth={true}>` from `autumn-js/react`.

### 8. Billing page — `src/routes/dashboard/billing.tsx` (new)
New route under the existing `dashboard.tsx` layout (inherits auth/org gating). Copy the structure of `src/routes/dashboard/account.tsx` (cards + `Route.useRouteContext()` for `session`). Use Autumn React hooks (`useCustomer`, `useListPlans` from `autumn-js/react`):
- Current plan + agent usage card (`useCustomer()` → `customer.balances`).
- `<PricingTable>` / plan cards calling `attach({ planId })` for upgrade.
- "Manage billing" button → `openCustomerPortal({ returnUrl: window.location.href })`.
- Restrict mutating actions to org owners/admins (`role` check, as `account.tsx` does with `isAdmin`).

### 9. Navigation
- Add `{ title: "Billing", to: "/dashboard/billing", icon: CreditCardIcon }` to `navItems` in `src/components/app-sidebar.tsx`.
- Add a "Billing" `<Link>` beside "Account" in the user dropdown `src/components/nav-user.tsx` (~line 70).

### 10. Env
Document `VITE_*` Autumn vars only if Autumn's client SDK needs a publishable key; with `useBetterAuth` the frontend talks to Autumn through our Better Auth endpoints, so likely nothing new is required — verify against `autumn-js/react` docs during implementation.

## Docs

- New `docs/billing-api.md` describing the `/api/billing` route + the Autumn-plugin endpoints and the plan/feature model.
- New row in `docs/api-index.md` mapping `src/api/billing.ts` → `/api/billing` → `docs/billing-api.md`.
- Note the gating behavior (402 on agent/webhook limits) in `docs/users-api.md` and `docs/webhook-endpoints-api.md`.

## Critical files

- New: `packages/server/src/lib/billing.ts`, `packages/server/src/autumn.config.ts`, `packages/server/src/api/billing.ts`, `packages/server/src/schemas/billing.ts`, `packages/web/src/routes/dashboard/billing.tsx`, `docs/billing-api.md`.
- Edit: `packages/server/src/lib/auth.ts` (plugin), `packages/server/src/api/index.ts` (mount), `packages/server/src/api/users.ts` (gate + track), `packages/server/src/api/webhook-endpoints.ts` (gate), `packages/server/src/lib/env.ts`, `packages/web/src/routes/__root.tsx`, `packages/web/src/components/app-sidebar.tsx`, `packages/web/src/components/nav-user.tsx`, both `package.json`s, `docs/api-index.md`.

## Verification

1. `bun install`, then `bun run typecheck` (passes across core/cli/tui/web/server).
2. Create an Autumn account, set `AUTUMN_SECRET_KEY` in `packages/server/.env`, run `bun run --cwd packages/server billing` (`atmn push`) to publish the products; confirm plans/features appear in the Autumn dashboard.
3. `bun run dev` — sign in, open `/dashboard/billing`: pricing table renders, current plan shows Free with 1 agent allowance.
4. On the Free plan, create a 2nd agent from the dashboard → expect a 402 "limit reached"; upgrade via the pricing table (Autumn/Stripe test card), then creating the agent succeeds. Delete an agent and confirm the balance decrements.
5. Webhook endpoint create is blocked on Free, allowed on Pro/Team.
6. Add a server test under `packages/server/tests/api/` for the billing route and the agent-create gate, mocking the `autumn` client (the suite already mocks Drizzle, so mock `@/lib/billing`'s `autumn`); run `bun run --cwd packages/server test`.
7. `bun run validate` before considering done.

## Open questions (resolve during implementation)

- **Fail-open vs fail-closed** when Autumn is unreachable (plan assumes fail-open for gates). 
- Final **prices** and exact **agent/webhook limits** per tier.
- Whether `webhooks` should be a boolean entitlement or a numeric cap.
