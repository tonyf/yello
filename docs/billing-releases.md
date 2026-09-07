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

See Autumn's [production guide](https://docs.useautumn.com/documentation/getting-started/deploy)
and [plan versioning guide](https://docs.useautumn.com/documentation/customers/versioning).
