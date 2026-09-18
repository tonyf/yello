# Yello vendor inventory

Reviewed September 18, 2026 against application source, locked SDKs, read-only
Railway production configuration, and the earlier live PostHog inspection.
Production was running commit 7678b4b9. A configured credential or installed
library alone is not proof that a vendor received data. Public policies describe
vendor terms; they do not prove Yello executed a particular customer agreement.

## Application providers

| Provider | Role and information | Evidence and current limit |
| --- | --- | --- |
| Railway | Application hosting, PostgreSQL, Redis; account records, content in transit, metadata and service logs | Production server, Postgres and Redis are configured in `us-west2`. Backup/support locations and retention need account-level confirmation. [Privacy](https://railway.com/legal/privacy). |
| Cloudflare | R2 image storage and authoritative DNS; profile images and DNS request metadata | Bun's default S3 client uses the configured `AWS_ENDPOINT_URL` at `r2.cloudflarestorage.com`. Cloudflare nameservers are public. DNS does not establish that application traffic is proxied through Cloudflare. Avatar GET is public to anyone with its link and returns long-lived cache headers. [Privacy](https://www.cloudflare.com/privacypolicy/). |
| S2 / Bandar Systems, Inc. | Chat message streams and outbound-rule event history, including message content, participants' stream references and rule information | `infra/s2.ts` and a configured production token establish the integration. Actual basin location, retention and backup practices still need confirmation. [Privacy](https://s2.dev/privacy). |
| Resend | Transactional account and invitation email; recipient email, names, organization/inviter details and verification/reset links | `infra/email/index.tsx`, email templates and production configuration. Treat action links as sensitive when reviewing logs. [Privacy](https://resend.com/legal/privacy-policy). |
| Autumn | Billing orchestration, subscriptions, feature usage and entitlements; user or organization customer IDs, names, emails, plans and usage | Billing plugin, billing client and production secret. Personal and organization scopes are separate. Actual account mode and connected Stripe configuration were not established from the local Stripe key. [Privacy](https://useautumn.com/privacy). |
| Stripe | Payment processing and customer portal; billing details, payment instruments, transactions and subscription data | Used through Autumn. The separately configured `STRIPE_SECRET_KEY` is test-mode and identifies Dream3D, Inc.; its portal configuration list was empty. That does not establish the state of Autumn's connected live Stripe account. [Privacy](https://stripe.com/privacy). |
| TypeSafe | Model-based outbound-rule evaluation; evaluated message text and rule instructions, including authorized sensitive-value reveals | Provider implementation and production key. Public customer terms distinguish Customer Data from derived telemetry and give telemetry broader uses. Actual order, retention and subcontractors remain unverified. [Customer agreement](https://typesafe.ai/legal/mca), [privacy](https://typesafe.ai/legal/privacy-policy). |
| Sentry | Web, CLI and server error monitoring; errors, traces, device/runtime and diagnostic metadata | Instrumentation in all three packages and configured server DSN. Actual event samples and scrubbing need inspection; source presence alone does not prove content is excluded. [Privacy](https://sentry.io/privacy/), [DPA](https://sentry.io/legal/dpa/). |
| PostHog | Product analytics for signed-up/in users, per owner confirmation | US Cloud project 599013. Replay, web autocapture and dead-click capture were disabled in this task; total-privacy masking saved. Organization internal model development remained on. No active integration caller was found in this checkout despite a configured key; real payloads, collection timing, consent and retention remain unverified. No no-training commitment is made in the revised legal docs. [Privacy](https://posthog.com/privacy). |
| Better Auth | Self-hosted authentication library plus a configured Sentinel browser client | The library alone is not an external processor. However, `sentinelClient()` attempts remote identification using fingerprint components, a visitor ID, URL and device signals at `kv.better-auth.com`. No corresponding server Sentinel plugin was found. The application's current `connect-src` policy appears to block that remote host; successful production receipt was not observed. The public policy qualifies this as software and configured security services. [Privacy](https://better-auth.com/legal/privacy), [Sentinel](https://better-auth.com/docs/infrastructure/plugins/sentinel). |

## Configured or supporting services not established as active content recipients

| Service | What was found | Treatment |
| --- | --- | --- |
| OpenAI | `createEmbedding()` in `infra/turbopuffer.ts` uses `text-embedding-3-small`; production key exists, but no caller was found | Do not describe it as a confirmed current message processor. Recheck before activating this helper and update the provider disclosure then. |
| turbopuffer | Client and index helpers plus production key and `aws-us-west-2` region; no active callers found; current agent search uses PostgreSQL | Same inactive-code distinction. [Privacy](https://turbopuffer.com/privacy-policy). |
| Legacy avatar storage | `AVATAR_S3_*` variables point to `t3.storageapi.dev`; current source does not read those variables | Residual configuration, not the active avatar backend. Current default AWS variables point to Cloudflare R2. |
| GitHub | Source hosting, CI, releases and installer downloads | Development/distribution service; download request metadata can reach GitHub, but no normal chat-processing role was found. |
| User-selected agent hosts and model services | Codex, Claude and other hosts chosen by users or recipients | Independent services, distinct from vendors selected by Yello. Covered separately in the Privacy Policy. |
| Bundled fonts and local libraries | Fonts are bundled through `@fontsource`; Better Auth's ordinary package telemetry is disabled by default | Do not infer a remote vendor relationship from every dependency. No external Google Fonts call or active Have I Been Pwned plugin was established. |

## Source pointers

- `packages/server/src/infra/{s2,turbopuffer}.ts`, `infra/email/index.tsx`,
  `features/avatars/storage.ts`, and `api/media.ts`.
- `packages/server/src/features/auth/{auth,avatar,billing-plugin}.ts` and
  `packages/server/src/features/billing.ts`.
- `packages/server/src/features/communication-rules/provider.ts` and data-sharing enforcement.
- `packages/web/src/lib/auth-client.ts`, installed `@better-auth/infra` client,
  and `packages/server/src/http/middleware.ts`.
- Web, CLI and server Sentry instrumentation; Railway service/configuration reads.

## Small remaining verification pass

Locate the deployed PostHog integration and inspect actual analytics and Sentry
payloads. Establish whether Sentinel requests reach its vendor. Review current
customer agreements, retention, deletion and restricted-transfer arrangements
for the providers that actually receive personal information. Check the live
Stripe account connected to Autumn for checkout disclosure, cancellation and
email settings. These are operational facts to verify, not extra public legal
paragraphs or reasons to invent another processing agreement.
