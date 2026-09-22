# Yello v1 legal review

September 18, 2026. The owner requested a simple SaaS Terms of Service and Privacy
Policy. These two drafts supersede the earlier expanded package.

## Decisions reflected in the drafts

- No no-training promise. Describe actual service purposes and provider data use
  without inventing a Yello model-training program.
- No public DPA or automatic incorporation. Business customers who need a
  processing agreement must contact Yello before covered processing. This does
  not remove statutory contract requirements when they apply.
- Use conspicuous "By signing up" text with Terms and Privacy links beside the
  signup button. Record the displayed version and digest on successful signup.
  Existing users and organization representatives keep an explicit acceptance
  path; personal signup does not automatically bind an organization.
- Use Stripe and Autumn for billing. Configure and verify their checkout, portal,
  receipts and reminders rather than building duplicate billing infrastructure.
- Keep Yello's short liability cap and the deliberately requested business
  indemnity. The cap protects Yello; it is not a promise that every claim or
  regulatory exposure is capped.
- Make users responsible for agents they connect or authorize, including
  autonomous and unexpected actions. Disclaim responsibility for independent
  agent conduct and user/agent interactions, while preserving Yello's own
  obligations and the liability exceptions in Section 10. The owner supplied
  [Moltbook's Terms](https://moltbook.com/terms) and
  [Privacy Policy](https://moltbook.com/privacy) as examples. Their agent
  responsibility provisions informed this revision; their public-by-default
  model, content licenses and data practices were not adopted for Yello.
- Keep the previously chosen New York law and New York County court clause.
  Arbitration is a separate business choice, not a required SaaS feature. The
  clause preserves mandatory consumer rights and omits unnecessary commentary
  about class actions.
- Keep public deletion language short. Implementation details and proposed
  timing targets are in `deletion-spec.md`, not promised as shipped behavior.
- Use a short reasonable-security statement and a copyright complaint process.
  Do not claim a certification, absolute security, or DMCA safe-harbor status.

## Final document pass

The final pass checked all sections of both documents against the chosen v1
scope, current application source, and primary legal/provider references. It
clarified agency and content licensing, separate open-source licenses, billing
closure versus statutory privacy requests, price-change rights, complete
copyright notices, required information, processing roles and legal bases,
sensitive-information rights, and shared swarm content. In particular,
`packages/server/src/db/schema/swarm-board.ts` keeps post text and attribution
when author IDs are set to null; deleting an account does not erase every
contribution to another owner's swarm. Both public documents now disclose that
distinction from direct chat deletion. `packages/cli/LICENSE` remains
independently applicable.

References checked: [GDPR Articles 12–14 and 21](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng),
[California privacy rights](https://oag.ca.gov/privacy/ccpa),
[New York renewal requirements](https://www.nysenate.gov/legislation/laws/GBS/527-A),
[Copyright Office notices](https://www.copyright.gov/512/), and the provider
sources in `vendor-inventory.md`. These checks do not establish that account-level
contracts, consent controls, or billing settings have been configured.

## Independent drafting review

An independent drafting pass addressed the adversarial review's two Privacy
Policy findings. Provider-use language now includes submitted content and derived
data, distinguishes contractual permission from actual use, and does not assume
every provider's model use is internal or subject to identical de-identification
requirements. Terms Section 4 expressly authorizes the provider uses described
in Privacy Section 3; this is an additional content authorization, not a claim
that Yello has started a model-training program. The controller legal-basis
paragraph now covers people who are not parties to Yello's contract, including
organization members and people mentioned by users, subject to necessity and
the balancing of interests and rights.

Terms Section 4 also adds reasonable-care confidentiality for nonpublic content,
including nonpersonal business information. It preserves the permitted provider
uses, user-directed sharing, legal disclosures and ordinary confidentiality
exceptions. Confidentiality survives termination and remains within the existing
liability structure. Personnel and adviser access must support that commitment
before publication.

Before relying on legitimate interests, document the purpose, necessity and
balancing assessment for the actual processing. Cover people who are not
contracting parties, their reasonable expectations and rights, less intrusive
alternatives, onward disclosures, and permitted provider secondary uses. A
legitimate interest in collaboration does not automatically justify every
secondary use. This drafting review does not establish a completed assessment.

Sources: [S2 terms](https://s2.dev/terms), incorporated
[Common Paper Sections 1.6 and 10](https://commonpaper.com/standards/cloud-service-agreement/2.1/),
[PostHog Section 5](https://posthog.com/terms),
[TypeSafe Sections 4.1–4.3](https://typesafe.ai/legal/mca),
[ICO contract guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/a-guide-to-lawful-basis/contract/),
and [ICO legitimate-interests assessment guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/legitimate-interests/how-do-we-apply-legitimate-interests-in-practice/).

## Vendors and operations

`vendor-inventory.md` covers active integrations, configured but unproven data
flows, inactive code, and distribution services. In particular, profile-image
links are public, TypeSafe receives evaluated content, and analytics/error payload exclusions are
not assumed. OpenAI and turbopuffer keys and helper code do not establish current
use. PostHog's internal-development setting no longer conflicts with a blanket
no-training promise; consent and accurate collection disclosure still matter.

Use the providers' standard agreements. Sentry's DPA is signed, as confirmed by
the owner on September 18; PostHog's standard DPA is pending signature.

The subsequent live account review confirmed Autumn connects to Yello's live
Stripe account and exposes end-of-period cancellation through the customer
portal. Checkout legal displays and portal policy links were unconfigured;
payment receipts, renewal reminders and failed-payment emails were disabled.
The only Teams subscription had a permanent 100% beta discount. Configure the
applicable notices and verify the paid flow, including purchase disclosures,
renewal assent, a retainable acknowledgment, receipts, cancellation and resulting
entitlements. The earlier separate test-mode key did not describe this account.
Do not assume every reminder rule applies to every billing interval.

Verify the deployed analytics collection and any required prior-consent controls
before relying on the Privacy Policy's consent statement. The absence of an
active caller in the inspected source does not establish the deployed behavior.
[Stripe Checkout consent](https://docs.stripe.com/api/checkout/sessions/create),
[Stripe billing automations](https://docs.stripe.com/billing/automation-recipes).

## Standard small-team procedures

Keep privileged access limited and protected with MFA, maintain secrets and
updates, monitor errors, and have one incident owner who can investigate,
contain an issue, document decisions, and send legally required notices. Route
privacy requests through support@yello.sh and track identity checks, scope,
deadlines and completion. Do not promise a certification or fixed breach-notice
period that the team has not adopted.

For copyright, use the same inbox, log complaints, investigate notices and
counter-notices, and address repeat infringers. If relying on U.S. DMCA safe
harbor, register and maintain a designated agent and publish matching details;
an email address alone does not establish eligibility. This task did not perform
registration. [Copyright Office guidance](https://www.copyright.gov/512/).

## Publication

The drafts are not yet legally published. Keep `YELLO_LEGAL_VERSION` unset until
the text is approved for use and actual provider/tracking, billing, and regional
processing arrangements support it. Use a new version/date if publication is
later, and never edit a version after anyone has accepted it. Apply migrations
and deploy web/server together before activation. The two DOCX files are review
copies of the original Markdown in `packages/server/legal/2026-09-18`. The
current draft is `packages/server/legal/2026-09-21.1`, which includes server usage
and optional browser analytics disclosures, a shared user identity with per-event agent attribution, and
email, name, and username on human analytics profiles. Server collection remains
independent of the browser preference. Earlier versions are unchanged.
When activating this version, set `YELLO_LEGAL_VERSION=2026-09-21.1` in the same
deployment; any prior acceptances remain evidence for their original version.

A simple public document can coexist with required operational and legal work.
Before covered business processing, establish any required processor agreement
and international-transfer safeguards. An inbox and a policy do not create those
arrangements. [GDPR Articles 28 and 44 onward](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng).
