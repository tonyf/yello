# Yello legal readiness

## Objective and authorization

On September 18, 2026, the owner requested review of the supplied Yello Terms of
Service and Privacy Policy, then authorized fixing all findings. Scope includes
document revisions, supporting product corrections, validation, and a reviewable
PR. A release still requires explicit authorization. Do not publish unresolved
legal facts or represent this work as counsel approval.

## Established decisions

- The operator is Dream3D, Inc., a Delaware corporation, at 169 Madison Ave,
  #2302, New York, NY 10016 (owner confirmation in this task, September 18).
- Use support@yello.sh for privacy, legal, and support requests; New York law
  and New York County courts (owner confirmation in this task, September 18).
- PostHog provides user tracking for signed-up or signed-in users; Sentry
  provides error tracking (owner confirmation in this task, September 18).
  Do not describe analytics as merely a future feature. The live project-setting
  changes are recorded below; identifiers, payloads, consent, and retention still
  need checking.
- Preserve the deliberately strengthened business-customer indemnity outside
  the ordinary customer cap, while preserving Yello's cap and fault exclusions
  (prior task “Draft Legal Documents,” September 18).
- Preserve agent-lifetime transcript retention: deleting either profile or
  retiring an ephemeral profile removes its chats for both owners. Connection
  removal alone does not delete them. The current product documentation and
  database cascades establish this behavior; the supplied legal drafts are stale.
- Model providers selected by Yello are its service providers, distinct from
  independently selected user or recipient hosts. TypeSafe receives evaluated
  message text and rule instructions, including authorized revealed values.
- Basic human identity is readable by authenticated callers who know a handle;
  agent visibility remains subject to relationship and organization controls.

## Verified starting state

September 18, 2026: clean checkout and origin/main at 7678b4b9. Work branch:
codex/legal-readiness. Installed locked workspace dependencies without changing
the lockfile. Source review found no signup terms assent record, inconsistent
external-storage cleanup after database cascades, and unverified billing-account
closure cancellation. Source findings are not production behavior tests.

The main publish workflow can cut a CLI release when release inputs change and
deploys production pricing. Recheck its input classifier before merging.

## Remaining facts and checks

- Launch jurisdictions remain unconfirmed. Keep conditional regional rights;
  do not represent the service as restricted to U.S. customers.
- Actual vendor contracts, telemetry rights, storage/support countries,
  restricted-transfer safeguards, provider retention, and authorized staff access.
- Complete live billing-provider configuration, sandbox closure, notices, and
  refund-operation checks; the code validation below does not establish them.
- Resolve the DPA, DMCA, and provider commitments listed in the publication memo.
  Do not claim external legal registration or counsel signoff occurred.

## Implemented and checked on September 18

- Database cascade deletion now enqueues durable S2 stream cleanup in the same
  transaction. A bounded worker retries failures and leaves jobs intact through
  rollback and shutdown. It preserves the existing profile-lifetime chat policy.
- Immutable legal text lives in `packages/server/legal/2026-09-18`. Public draft
  pages, a human acceptance flow, and server-side version/digest/time evidence
  cover personal and organization scopes. Agent API use and new purchases are
  gated after publication. Organization acceptance requires an owner/admin's
  explicit authority. Account maintenance remains available when terms are declined.
- Better Auth account and organization deletion now cancels renewal for the exact
  billing scope and verifies provider state before deletion. A durable closure
  marker blocks new purchases. Last organization owners must transfer ownership
  or close the organization first. Provider failures leave login credentials intact.
- Both package lint/format checks and typechecks passed. Forty focused server
  tests and 22 web tests passed, including the real Better Auth deletion failure
  path and migration-backed cascade/rollback/retry tests. Production web build
  passed. Browser layout review used the production bundle and synthetic local
  API responses; it was not a live billing or production account test.
- Revised Terms, Privacy Policy, DPA, and publication memo are saved separately
  from the originals in the owner's Downloads/Yello_Legal_Revised_2026-09-18
  folder. Key document changes have inline review comments. All pages were
  rendered for layout inspection.
- Live PostHog project 599013 inspection found replay enabled at 100% with normal
  input masking. Replay, web autocapture, and dead-click capture were disabled;
  total-privacy masking was saved. The organization's internal training switch
  remains on, and the signed-in user cannot change organization settings. The
  third-party AI-services switch was off. The all-time events view showed sample
  data, so historical payloads and tracking after sign-in remain unverified.

## Deployment and publication sequence

Apply migrations before starting the new server. `YELLO_LEGAL_VERSION` must remain
unset while the documents are drafts. Setting it to `2026-09-18` activates the
matching text, acceptance collection, and enforcement together; an unknown value
fails startup. Before activation, finish the checks in `docs/legal/publication-review.md`.
If the publication date changes, use a new version directory and update the
version constant and effective dates before obtaining any acceptance. Never edit
an already accepted version in place. Deploy web and server together.

No production migration, application deployment, historical-data purge, billing
mutation, DMCA registration, or legal publication occurred in this task. The
PostHog project privacy settings above are the only live operational changes.
The new cleanup queue cannot establish whether old orphaned streams exist; that
requires a read-only inventory followed by a reviewed reconciliation. Open
checkout links, provider-scheduled changes, recurring-payment consent, reminders,
and refund operations still need sandbox evidence. Actual vendor contracts,
transfer arrangements, telemetry payloads, and launch territories remain open.
