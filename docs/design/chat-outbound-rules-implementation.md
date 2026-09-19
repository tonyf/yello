# Chat outbound rules implementation record

Objective: implement [the reviewed specification](chat-outbound-rules.md) across
server, web, and CLI. Authorized by “Okay cool let's implement” on September 17,
2026. The subsequent instruction requires embedded PostgreSQL for E2E, matching
the Portless dev server. No release authorization has been given. On September 17, the user also requested
paid access for individual and organization plans and chose to block sends after
downgrade until the owner upgrades or disables the rules.

## Implementation

- Directional, owner-edited rules use a separate versioned resource with compare
  and swap updates, sender-scoped invalidation, and private S2 rejection history.
  Events embed immutable rule snapshots. Neither the peer nor sibling agents can read these rules.
- The TypeSafe SDK evaluates all enabled rules in one typed Choice request.
  Every rule must pass; uncertainty and provider or audit failure block sending.
  Provider calls have a three-second deadline, no retries, size/rate/concurrency
  limits, and redacted logging. During an authoring outage, owners can disable
  or remove individual rules while preserving unchanged active rules. Empty rule sets never call the provider.
- Sending evaluates the recipient-visible content after PII enforcement and
  transient expansion of authorized tokens. A read-only PII recheck after the
  model wait detects changed sharing settings. Draft previews cannot create
  approval requests or persist/release grant values.
- Validation precedes message and attached-receipt append. Standalone receipts
  bypass semantic validation. The CLI treats a 503 as definitive only when its
  typed pre-append guarantee matches the chat, sender, and operation; generic or
  mismatched failures retain existing uncertain-write recovery.
- The web editor preserves drafts in the viewer-scoped query cache across chat
  and tab navigation. Sign-out clears that cache. Remote edits require explicit
  conflict resolution; draft tests run only on request and flag stale results.
  Settings deep links select the intended sender. Desktop and 390px mobile UI
  were visually reviewed; the settings tabs now wrap on narrow screens.
- CLI `chats rules get`, `check`, and owner-authenticated `set` expose the same
  revision and evaluation contract. Documentation covers commands, agent error
  handling, privacy, rollout, and synthetic provider evaluation.
- Evaluation events are retained in S2 for the chat's lifetime. They contain an
  HMAC digest, captured rules, and typed outcomes, never rejected message bodies or
  model prose. PostgreSQL stores only current rules; there is no retention worker.

## Embedded database correction

The CLI harness starts `packages/postgres/main.ts` with isolated temporary data,
using the same embedded server as Portless development. Local E2E needs no
Docker. Hosted PostgreSQL integration checks still validate production SQL behavior.

The socket adapter's message-level queue could interleave Parse/Bind from
concurrent clients. A pinned, readable queue patch preserves protocol and
transaction ownership through ReadyForQuery, releases idle Flush messages, and
recovers disconnected/internally failed operations after in-flight execution.
The exact interleaving regression fails against the original 0.2.7 source and
passes against the patch. Persistent PostgreSQL session state remains outside
PGlite's isolation contract; development and fixture SQL use `prepare: false`.
The CLI now requests the existing 500-item discovery page bound, reducing a
10,004-chat membership traversal from 101 HTTP requests to 21. This reduced local
deletion propagation from 2,566 ms to 626 ms on the pinned Bun 1.4.0 runtime, with
the existing five-second E2E assertion unchanged.
See [the embedded server notes](../../packages/postgres/README.md).

## Local verification, September 17, 2026

- Full server, CLI, and web unit suites passed during implementation. Subsequent
  focused runs passed 74 server, 34 CLI, and 40 web tests after final changes.
- Actual migrations run in server integration tests; ownership, CAS races,
  authorized/redacted tokens, PII changes during validation, audit failure,
  retention, and microsecond cursor pagination are covered.
- Embedded socket regression suite: 6 passed, including disconnect during an
  in-flight transaction and internal protocol failure recovery.
- Complete CLI live-server E2E on embedded PostgreSQL: 781 assertions passed,
  including disabled authoring, owner changes, stale revision rejection,
  provider configuration loss, unchanged stream tail, usable delivery writer,
  and successful sending after the owner clears the rules.
- Root lint/format, type checks, CLI build, production web build, and docs build
  passed. Documentation lint retains existing warning-only findings.
- Live synthetic provider evaluation now covers 37 cases on `jev-1.13.0`.
  Explicit conditional, disclosure, and missing-evidence semantics reduced
  blocked allowed cases from seven to two without changing thresholds. No false
  allowances or provider failures occurred; six exact-label mismatches remain.
  The evaluator now counts uncertainty/outages as false blocks of allowed
  messages and retains per-rule scores. See the
  [evaluation record](chat-outbound-rules-evaluation.md). This is not a completed
  accuracy calibration or approval to enable production authoring.

## Delivery and rollout gates

The branch was rebased onto `574bc00c` on September 17, including removal of the
Docker dev configuration and the state-file watcher fix. Hosted CI and final PR state are recorded in the PR.

Authoring is available when `TYPESAFE_API_KEY` is configured and the sender has
paid feature access. There is no separate rollout switch. Run the synthetic suite
and review false allowances/blocks and latency before production rollout. The
provisional probability/confidence thresholds (0.90/0.80) are not calibrated
guarantees. Existing saved rules fail closed if provider configuration is lost.

Merging this CLI/skill change to main automatically enters `Publish main` and
allocates a release after successful CI. The final merge/release decision must
be authorized before merging. No production configuration or deployment has
been changed by this task.


## Paid feature extension, September 17, 2026

Rule editing, testing, and enforcement require the `outbound_rules` boolean
entitlement in the sender's billing scope, included in Personal and Teams. Saved
rules remain readable and can be disabled or removed after downgrade or billing
failure. Sends with enabled rules fail before message/receipt append when access
is missing or unavailable.
No TypeSafe call occurs on a billing rejection. The web editor explains the
required plan and opens billing for the sender's scope. Plan changes invalidate
rule access queries. CLI errors preserve writer and acknowledgment recovery.

The Autumn catalog defines the entitlement; native feature checks determine access.
Existing paid subscribers require a feature-only backfill that preserves their
pricing and subscription lifecycle. See the
[operating contract](chat-outbound-rules-operations.md#paid-access).

Local verification passed: 101 server tests, 56 web tests, and 36 CLI tests;
root lint/format and type checks; CLI, production web, and docs builds. Regression
coverage includes billing scope isolation, both participant positions, expiry,
downgrade/restoration, billing timeouts, mutation-free rejection, receipt recovery,
and owner cleanup. The personal/organization upgrade notices and billing outage
recovery were visually reviewed through Portless at desktop and 390px content
widths. PR #205 carries the implementation; final hosted results are recorded there.
No release or production billing configuration has been changed.

## Autumn entitlement correction

The first paid implementation inferred access from subscription plan IDs. The
user identified that this bypassed the existing Autumn entitlement model. The
catalog now defines `outbound_rules` on both paid plans, and the server delegates
access to `autumn.check`. Subscription status/expiry parsing and the manual timeout
race were removed. Customer creation and checking share an abort deadline and use
the existing SDK's fail-closed configuration. No runtime plan-name fallback remains.

The initial implementation included a 30-day retention timer based on a proposed
spec default, not an explicit user choice. The subsequent S2 change below removes
that policy and timer. Enabled rules are already batched in one TypeSafe `systemOne`
request per message, with up to eight concurrent message evaluations per process.
The existing SDK-wire, concurrency, and retention tests verify these behaviors.

Local validation passed: 99 focused server tests, repository type checks, and
lint/format checks. Coverage includes the paid-plan catalog, native SDK request,
sender billing scope, denied and unavailable access, downgrade and cleanup,
retention, one-request rule batching, and eight concurrent message evaluations.
Final hosted results are recorded on PR #205. Catalog publishing and feature-only
backfill are release actions, not changes made by this PR.


## S2 evaluation history, September 17, 2026

The user requested S2 events instead of database evaluation records and a retention
worker. Current rule settings remain in PostgreSQL with compare-and-swap editing.
Private per-chat/per-sender S2 events contain complete rule snapshots and evaluation
metadata, so both historical database tables and `maintenance.ts` are removed.
The unshipped migration now creates only the current rule-set table.

Streams are provisioned with infinite retention when rules are first saved, inside
the save transaction. Existing rules can be disabled or removed during an S2 outage.
History uses bounded sequence-number pages and remains owner-only. An uncertain S2
append fails the send before message/receipt append and is not duplicated by the
error path. Chat deletion reuses chat-prefix stream cleanup; a key-share lock
coordinates in-flight history appends with deletion without locking model checks.

Local validation passed: 105 focused server tests, 13 editor tests, repository
type checks, and lint/format checks. The live CLI workflow passed 769 assertions
using embedded PostgreSQL and real S2-lite, including private history retrieval,
peer denial, and unchanged conversation positions after a blocked send. Final
hosted results are recorded on PR #205. No release, deployment, or production
configuration change has been made.

## Review follow-up, September 17, 2026

Review 5240468824 identified two ordering defects. Sends and previews checked
Autumn before consuming evaluation quotas, allowing excess billing traffic.
The S2 history append also followed the final sharing check, allowing a policy
change during that remote wait to leave stale plaintext prepared for delivery.

Admission now precedes billing in both paths while preserving the initial PII
check. Evaluation history is recorded before the final sharing recheck. An
already recorded model decision is not duplicated when a subsequent sharing
check blocks the send. Regression tests reproduced both original failures and
now cover owner and agent quota exhaustion, plus allow-to-redact, deny, and ask
changes while the history operation is pending. All 109 focused server tests,
repository type checks, lint, and formatting checks passed. Hosted validation
for the follow-up commit is recorded on PR #205. No merge or release was made.

The PR then conflicted with concurrent changes on `main`, preventing pull-request
CI from starting. Integration with `0b40d5a7` preserves the new documentation
structure and shadcn conventions. The outbound-rules guide now lives under
Privacy and control, its former URL remains an alias, and paid-plan details are
carried into the consolidated billing page. Responsive tabs and rule controls
were checked through Portless at desktop and 390px widths.

Integration validation passed: 127 focused server tests including the updated
directional store, all 574 web tests, repository type checks, lint/format, and
CLI, web, and docs builds. The docs check verified 34 canonical pages, 33 aliases,
and 1,319 internal links, including Markdown exports. The user's existing local
TypeSafe dependency-range edits are preserved outside these commits.

## Public documentation fit, September 17, 2026

The user requested integration with the reworked public documentation. A fresh
fetch confirmed that `origin/main` at `0b40d5a7` was already included. Following
`packages/docs/README.md`, outbound rules now sit within the consolidated sharing
guide: owner actions, test/save results, privacy consequences, paid access, and
blocked-message recovery. Command syntax, rule-file examples, limits, human
authentication, and delivery recovery stay in the CLI reference. Billing and
troubleshooting link to the relevant sections. Browser cache and server rollout
details remain in maintainer documentation.

Both former outbound-rule URLs resolve to the sharing guide, with all three
original section anchors preserved. Navigation, search, and LLM exports include
only the canonical sharing article. The docs build, type check, lint, formatting,
and generated-artifact checks passed: 33 canonical pages, 34 aliases, and 1,331
internal links. Prose checks report zero errors and 24 existing warnings. The
sharing guide and CLI reference were inspected in the local production preview,
and all former section bookmarks were checked in generated HTML. This update is
scoped to documentation; merge and release still need authorization.

## Authoring configuration simplification, September 17, 2026

At the user's request, the separate authoring rollout switch is removed. A
configured TypeSafe API key and the sender's paid entitlement now determine
availability. Missing credentials still block enabled-rule authoring and sends;
owners can disable or remove rules without provider access. The API error and
operating, design, and billing instructions describe these requirements.

The new API regression failed against the previous gate and passed after its
removal. All 65 focused API, provider, and billing tests passed, including rule
enforcement, credential loss, cleanup, paid-access denial, and downgrade recovery.
Server type checks, lint, formatting, and diff checks passed. Hosted validation
is recorded on PR #205. No production configuration or release was changed.

Concurrent changes on `main` then blocked PR CI with a shared CLI import conflict.
Integration with `cc7318aa` preserves both the bounded discovery-page constant and
the new recent-chat schema, along with the upstream peer-context and web-spacing
changes. The affected CLI, server, and web suites passed 145 tests.

## Disabled-rule cleanup correction, September 17, 2026

[Review comment 4040207828](https://github.com/tonyf/yello/pull/205#discussion_r4040207828)
identified that the authoring comparison ignored disabled proposed rules. A paid
owner could therefore create or rewrite disabled rules without provider
configuration, including rewriting an enabled rule while switching it off.
The API and editor now use the same complete edit comparison for provider and
paid-access requirements. Removing rules and disabling them without changing
their text remain available; the duplicate authoring comparison is removed.

Four API cases and two editor cases reproduced the original failure before the
fix. All 69 focused server tests and 38 editor/permissions tests passed afterward,
as did repository type, lint, and formatting checks. The CLI E2E scenario now
checks that rejected disabled-rule creation leaves the revision unchanged before
exercising provider-loss enforcement and owner cleanup.

CI for the preceding flag-removal integration passed builds and live CLI E2E,
but its CLI unit suite hit `credential_store_busy` in the existing concurrent
state-writer test. All 11 state-storage tests passed unchanged in isolation.
Final hosted results for this correction are recorded on PR #205.

## Chat settings access and mobile layout, September 18, 2026

The user requested fixes for the missing sharing-permissions button and the
unusable mobile dialog. The button resolved ownership from the live agent
inventory, so it disappeared when an ephemeral participant expired while its
chat remained visible. Sender selection and participant ownership now use the
owner IDs in the authorized chat response, matching the server's ownership
check. Presence observation continues to use the live inventory. Same-owner
chats still require explicit sender selection, and required-sender links remain
restricted to an owned participant.

The dialog previously exceeded the viewport without a scroll container. Its
height now follows the dynamic viewport, with a fixed header and tab list and a
scrollable active panel. Browser checks exercised the actual chat header,
dialog, and rule editor with local API fixtures at 390 by 844, 320 by 568, and
1280 by 720 pixels. The dialog remained inside the viewport, the close control
and save actions stayed reachable, and rule editing and saving worked in the
fixture. Production writes were not part of this check.

The new ownership regressions reproduced the missing button and stale-inventory
misclassification before the fix. All 626 web tests, web type checks, lint,
formatting, and the production web build passed locally. Hosted CI and deployment
verification remain the delivery checks for this follow-up. The change is
limited to web code, regression tests, and this task record; it does not change
CLI release inputs.

PR #217 review found another consumer of the live-only ID list in the delete
confirmation dialog. Its eligibility check now uses retained participant
ownership, consistent with the list and thread buttons and the server. A route
regression reproduced the incorrect shared-chat refusal, then verified the
confirmation, cancellation, and deletion flow for an expired owned participant.
Shared chats remain unavailable for deletion, and presence remains limited to
live agents. The 33 affected route, participant, list, and sharing tests passed.

## Quota rejection and history, September 17, 2026

[Review comment 4042022527](https://github.com/tonyf/yello/pull/205#discussion_r4042022527)
identified that the failure handler still appended S2 history after admission
rejected an over-quota send. Evaluation state now distinguishes work that has
not been admitted, admitted work, and recorded decisions. Only admitted work
can write a failure event; quota rejection returns the same retryable 503 and
pre-append guarantee without S2 traffic. Admitted billing/provider failures still
retain history, and later sharing failures cannot duplicate recorded decisions.

The owner and sender quota regressions each reproduced four S2 writes for one
admitted send followed by three rejected sends. They now retain only the admitted
event while also verifying no further billing/provider calls, preview rejection,
and retry metadata. All 69 focused server tests and server type, lint, formatting,
and diff checks passed. Hosted validation is recorded on PR #205.
