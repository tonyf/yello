# Yello legal readiness

## Objective and authorization

On September 18, 2026, the owner requested a review of the supplied Terms and
Privacy Policy, then authorized fixing the findings. After reviewing the first
revision, the owner explicitly requested a simple v1 SaaS package: no no-training
promise, no public DPA, agreement at signup, existing Stripe/Autumn billing,
standard liability/dispute/security/copyright terms, a short deletion spec for
later implementation, and a review of all application vendors.

The owner then requested an express disclaimer for agent behavior and
interactions, with Moltbook's Terms and Privacy Policy as references. Section 3
now assigns responsibility for authorized agents' autonomous and unexpected
actions and disclaims responsibility for independent agent conduct and
interactions, preserving Yello's own obligations and nonwaivable liability.

The final full pass reviewed both documents against those decisions, relevant
source behavior, and current primary legal and provider references. It clarified
shared swarm content and attribution that survive author deletion, separate
software licenses, the content license for agent submissions, complete copyright
notices, price changes, and privacy requests independent of billing closure.
The Privacy Policy now distinguishes required information, controller/processor
roles, purpose-specific legal bases, sensitive-information rights, and provider
telemetry uses without assuming all telemetry is de-identified. No new product
or provider behavior was implemented in this final document pass.

The owner then requested an adversarial subagent review and an independent
drafting subagent to address its findings. The revision clarifies permitted
provider uses of submitted content and derived data, adds a matching Terms
authorization, covers people outside the relevant contract in the controller
legal-basis paragraph, and adds bounded confidentiality for nonpublic content.
Actual legitimate-interests assessments, confidentiality access arrangements,
analytics-consent verification and paid billing checks remain operating work;
the drafting pass does not certify those activities as completed.

The current two-document package and `docs/legal/publication-review.md` supersede
the earlier four-document package. The original and earlier Word files remain
untouched. Scope includes document revisions, supporting product corrections,
validation, commits and a reviewable PR. Legal publication and any release remain
separate; do not claim counsel approval or verified production behavior from a
passing source test.

## Confirmed decisions

- Dream3D, Inc., a Delaware corporation, 169 Madison Ave, #2302, New York,
  NY 10016; support@yello.sh for support, privacy and legal matters.
- New York law and New York County courts. Retain the deliberate business
  indemnity and Yello's ordinary liability cap with its fault exclusions.
- PostHog analytics for signed-up/in users and Sentry error monitoring. No blanket
  no-training commitment. TypeSafe receives evaluated text and rule instructions.
- Deleting either agent profile or retiring an ephemeral profile deletes its
  Yello chats for both owners. Disconnecting or closing a terminal does not.
- Human profile identity is available to authenticated callers who know the
  handle; agent visibility is narrower. Image URLs themselves are public.
- Use the existing billing providers. New deletion requirements beyond the
  previously implemented fixes are specified, not implemented in this revision.
- Use standard agreements for all providers. The owner confirmed Sentry's DPA
  is signed and PostHog's DPA will be signed; PostHog remains pending signature.

## Current implementation

Branch `codex/legal-readiness`, draft PR 216, started from main `7678b4b9`.

The branch adds durable S2 deletion jobs at the database-cascade boundary, with
bounded retries and shutdown handling. Account and organization closure cancels
renewal for the exact billing scope and verifies provider state before deleting
credentials; a closure marker blocks new purchases. Last organization owners
must transfer or close their organization. These earlier fixes are retained.

Only Terms and Privacy are served and hashed. Once published, the signup form
shows "By signing up, you agree" beside linked terms and sends their version and
digest. Signup validation rejects stale text before account creation and records a
successful signup afterward. If recording fails, the existing acceptance gate
remains closed. Existing users, older clients and organization representatives
retain an explicit acceptance path. Account maintenance stays accessible.

The current Word review copies are in
`/Users/tonyf/Downloads/Yello_Legal_v1_2026-09-18` and reflect the original
`packages/server/legal/2026-09-18` documents. The current draft is in
`packages/server/legal/2026-09-20`, with revised analytics disclosures. It remains
unpublished, and the previous version is preserved. The simple deletion target is
`docs/legal/deletion-spec.md`; vendor evidence is in `docs/legal/vendor-inventory.md`.

On September 20, the owner requested branded web pages for these policies. The
public `/legal/terms` and `/legal/privacy` routes now share the landing page's
header, footer, typography and theme, rendering the existing canonical Markdown.
Numbered sections provide desktop navigation and a collapsed mobile contents
menu. At the owner's request, the pages do not show a draft notice. Unpublished
versions retain a noindex tag. This presentation change does not edit policy text or activate
acceptance. All 633 web tests, lint/format, typecheck and production build passed.
Local browser review covered both documents, all 23 section targets, anchor jumps,
light/dark themes, 320px and 390px layouts, and the shared landing header/footer.
The preview uses local API fixtures with the actual policy Markdown.

## Operational observations on September 18

Railway production was still running `7678b4b9`; no application deployment,
migration, billing mutation, historical purge, or legal publication occurred.
The main publish workflow can cut a CLI release when release inputs change, so
its classifier must be rechecked before any merge.

The only live changes were to Yello PostHog project 599013: replay, web autocapture
and dead-click capture disabled, total-privacy masking saved. Organization
internal model development remained enabled. Real payloads and consent timing
were not verified. Current production CSP allows same-origin and the configured
Sentry ingestion endpoint, blocking ordinary browser fetches to PostHog;
server-side tracking and historical receipt remain unproven. The owner-confirmed
analytics use is distinct from source verification.

Cloudflare R2 is configured for avatars; Railway hosts app/DB/Redis; S2 stores
chat streams. OpenAI and turbopuffer credentials/helpers have no active caller
in the inspected source. The separately configured Stripe key is test-mode;
its empty portal configuration list does not establish the configuration of
Autumn's connected live Stripe account.

## Validation and publication

The preceding revision passed all hosted CI. The v1 simplification passed all
617 local server tests (69 infrastructure-dependent skips) and 633 web tests,
both package lint/format checks and typechecks, and the production web build.
All four Terms pages and three Privacy pages were rendered and visually checked.
The production bundle's signup layout was checked with synthetic local API
responses; this was not a production account or live billing test. Hosted results
for the final commit are recorded in PR 216.

The subsequent agent-responsibility edit changes only legal text and review
notes. All 10 legal API and signup-acceptance tests passed with the revised
document digest. The updated four-page Terms review copy was rendered, visually
checked, and matched against the canonical text; the Privacy copy is unchanged.

The full final pass again passed all 10 legal API/signup-acceptance tests with
both documents' revised digest. Both Word copies match their canonical text and
are four pages each. Hosted CI also completed successfully for the preceding
agent-responsibility commit `8f9f540a` (run 35411441895); the final pass's hosted
result is recorded in PR 216.

The independent drafting revision passed all 10 legal API/signup-acceptance
tests. Each Word copy has 48 paragraphs matching the canonical text and four
rendered pages, all visually checked. The independent reviewer confirmed the
provider authorization, confidentiality, retention and controller/processor
provisions are consistent as unpublished drafts. The preceding commit
`e617a140` passed all hosted CI (run 35418454977); the new result is recorded in
PR 216.

Keep `YELLO_LEGAL_VERSION` unset while reviewing. Setting it to the matching
version activates acceptance and enforcement. Use a new version/date if the
publication date changes; never edit text after acceptance. Deploy web/server
with migrations before activating. Confirm actual provider/tracking, billing,
and any required regional processing arrangements against the short review
note. A public DPA is omitted, but legally required processing agreements and
transfer safeguards still must exist before the corresponding processing.

## Optional analytics implementation — September 20, 2026

The owner authorized implementing the proposed global opt-in flow. The branch was
merged with current `origin/main` before changing the authenticated PostHog code.
No legal text, effective date, provider agreement or live consent was changed.

Consent is a personal account preference with explicit wording/version/time and
separate choice history. A nonblocking dashboard prompt and Settings → Privacy
provide opt-in, refusal and withdrawal. Account-bound requests and revision checks
prevent another session or account switch from overwriting a choice. A pending
withdrawal stays in necessary local preference storage across reloads/tabs until
saved; unavailable browser storage can only preserve that safeguard for the page
lifetime. A failed save is visible and retryable.

The prior browser SDK had no custom callers. It is replaced with a first-party
endpoint that permits only named page categories and checks the current consent
on every send. Browser URLs, query strings, IDs, account fields, content, replay,
autocapture and feature flags are excluded. PostHog is removed from the browser
bundle and CSP. The capture request holds the consent row lock until forwarding
returns; new opt-ins rotate the provider identity so a delayed erasure cannot
affect the next grant.

Withdrawal/account deletion enqueue provider erasure in the same transaction.
The worker validates PostHog's person/event/recording deletion response and retries
failures. PostHog's capture acknowledgment precedes asynchronous person creation;
a no-match deletion response does not prove event erasure. After bounded retries,
those records remain `needs_review` with an error log. They are never reported as
completed deletions. Provider-wide erasure of other systems remains separate.

The adversarial implementation reviewer identified account-switch ownership,
reload persistence after failed withdrawal, and no-match deletion handling. All
three were addressed with regression coverage. A follow-up review caught delayed
opt-in responses clearing newer cross-tab refusals. Each refusal now has its own
storage marker; successful saves clear only markers observed when that choice
began. Both that race and stale cached preferences have regression tests, and
the reviewer cleared the final implementation. A PostgreSQL test using independent
connections is included in the existing hosted E2E job; the local Docker daemon
is unavailable, so hosted execution is required for that locking evidence.

Production Railway currently has a capture token and the older Vite build
settings, but no deletion-capable personal API key. Collection and new opt-ins
remain disabled until the runtime configuration in `packages/server/README.md` is
complete. Before activation, verify synthetic provider ingestion/deletion and
retire the old browser integration's capture credential or otherwise prevent
already-open old clients from continuing to ingest without consent. PostHog DPA
signature remains an operational prerequisite from the preceding review.

Validation and hosted results for the final implementation are recorded in PR 216.

The final local pass passed 634 server tests (71 infrastructure-dependent skips),
658 web tests before the last race correction, and all 19 focused analytics web
tests after that correction. Server/web lint, formatting, typechecks and the
production web build passed. A synthetic local preview verified off by default,
explicit opt-in, withdrawal, refusal across reload, and mobile layouts; this does
not establish live PostHog ingestion or erasure. The current release classifier
found no CLI release inputs changed since `cli-v0.3.15` (source `4498a1b7`).

## Privacy settings recovery — September 20, 2026

The owner reported an indefinitely loading preference, a disabled switch, and
redundant copy. A failed account check disabled the preference query, but its
`isPending` flag still appeared as loading. The fix distinguishes active loading
from an unconfirmed session or a request paused offline, and Retry refreshes the
session before retrieving the account-bound preference.

Saving consent is now separate from provider availability. Either choice can be
saved before collection is configured; collection remains off until all required
runtime configuration exists. The switch is beside one heading, with shorter
wording and no duplicate on/off status. The new wording is recorded as version
`2026-09-20.1`; prior refusals remain refused after wording revisions. Existing
capture authentication, version, revision and withdrawal safeguards remain.

Validation and delivery evidence are recorded in the follow-up PR. PostHog
credential creation still awaits the owner's approval; no provider settings or
legal acceptance are authorized by this UI correction.


## Stable server product analytics revision — September 20, 2026

The owner selected user IDs for human events and agent profile IDs for agent
events, independent of browser consent. The Privacy switch now controls browser
page analytics only. The September 20 policy draft discloses those identities
and does not describe this collection as anonymous. September 18 documents stay
immutable. Browser refusals survive the revised consent wording.

The implementation requires full PostHog capture and deletion configuration.
Account closure queues the human ID and current/retired agent IDs. Accepted
provider deletion requests are retained for reconciliation, not treated as
verified erasure. Before activation, resolve legacy raw-user browser deletions
and any required live-ID resets, check late SDK ingestion, verify ingested
synthetic events and deletion, and finish the pending provider agreement.
See `docs/design/aggregate-usage-analytics.md` for the current event contract.
