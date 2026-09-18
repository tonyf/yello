# Billing releases

The `Publish main` GitHub Actions workflow syncs pricing to Autumn production after CI passes
for the latest push to `main`. It publishes the tested commit's `packages/server/src/autumn.config.ts`,
which imports prices and plan names from `packages/server/src/protocol/billing.ts`.

Every eligible main publish reconciles the catalog. Unchanged pricing is a no-op. This also retries
changes from a previous failed publish without requiring another pricing edit. PRs do not publish.

## Configure production

Add `AUTUMN_PROD_SECRET_KEY` to the existing `yello / production` GitHub Actions environment.
Use an Autumn live secret key (`am_sk_live_...`) for the Yello organization. The workflow fails
if the secret is missing or is a sandbox key.

The Autumn production environment must have live Stripe connected. The deployed application uses
the live key as `AUTUMN_SECRET_KEY`; the publishing CLI uses `AUTUMN_PROD_SECRET_KEY` with `--prod`.
Publishing the catalog does not deploy the application or change Railway environment variables.

## Versioning and retries

The publisher explicitly selects `create_version` for every configured plan and disables migration
draft creation. Existing subscribers stay on their current pricing version. Migrate them separately
in Autumn when you intend to change their pricing.

The workflow serializes main publishes and skips commits already superseded on main. If publishing
fails, fix the credentials or catalog and rerun the failed job. A later successful main publish also
retries catalog synchronization. Inspect the **Publish production pricing** job for the result.

Sandbox remains separate. Run `bun run --cwd packages/server billing` with a sandbox
`AUTUMN_SECRET_KEY` configured to publish there.

## Free public-agent allowance

Every plan now grants unlimited public agents. The Autumn item must explicitly use
`unlimited: true`; `included: null` does not express that entitlement.

Publishing the catalog creates a new Free version. Existing Free subscriptions
must also be updated; otherwise their old one-agent allowance remains active.
Inventory active Free subscriptions and preview an update to the published Free
version, targeting each exact subscription ID with `noBillingChanges: true` and
`prorationBehavior: "none"`. Apply only when the preview has zero immediate and
recurring charges and changes only the Free allowance. Preserve other features,
cancellation schedules, and paid subscriptions. Verify both the customer balance
and a fresh `agents` feature check report unlimited access afterward.

See Autumn's [production guide](https://docs.useautumn.com/documentation/getting-started/deploy)
and [plan versioning guide](https://docs.useautumn.com/documentation/customers/versioning).

## Adding a paid feature

`outbound_rules` is a boolean feature included in Personal (`standard`) and Teams
(`org`). Free does not include it. Access uses Autumn's native feature check.
Catalog publication and existing-subscriber rollout are separate operations:
creating a plan version does not grant its new features to previous subscribers.

For the outbound-rules release:

1. Publish the checked-in catalog through the authorized release workflow.
2. Inventory existing `standard` and `org` subscriptions across pricing versions,
   including scheduled subscriptions. Inspect each subscription's expanded plan;
   skip subscriptions whose items already contain `outbound_rules`.
3. Preview an Autumn **Update Subscription** operation targeting each exact
   subscription ID and its current version. Add only the boolean feature:

   ```typescript
   const change = {
     customerId,
     subscriptionId,
     version: currentPlanVersion,
     customize: { addItems: [{ featureId: "outbound_rules" }] },
     noBillingChanges: true,
     prorationBehavior: "none" as const,
   };
   await autumn.billing.previewUpdate(change);
   // Apply only after confirming the preview adds just this feature and preserves
   // prices, seat quantities, discounts, renewal dates, and cancellation schedules:
   await autumn.billing.update(change);
   ```

4. Verify the subscription retains its price, seat quantities, discounts, renewal
   date, and cancellation schedule. For active subscribers, verify
   `autumn.check({ customerId, featureId: "outbound_rules" }).allowed` is true.
   A scheduled subscription's entitlement must not activate before that subscription.
5. Verify outbound-rule authoring for a paid sender with the TypeSafe API key
   configured. Authoring uses those requirements directly, with no rollout switch.

Do not move subscribers to the latest pricing version to grant this feature, and
do not issue permanent standalone flags: the feature must expire with the paid
subscription. A denied or unavailable check never falls back to a plan-name test.

This procedure is prepared for release; this PR does not publish the catalog or
modify live subscriptions. See Autumn's [feature checks](https://docs.useautumn.com/documentation/customers/check)
and [subscription updates](https://docs.useautumn.com/api-reference/billing/billingUpdate).
