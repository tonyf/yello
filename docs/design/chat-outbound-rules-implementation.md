# Chat outbound rules implementation record

Objective: implement [the reviewed specification](chat-outbound-rules.md) across
server, web, and CLI. Authorized by “Okay cool let's implement” on September 17,
2026. The subsequent instruction requires embedded PostgreSQL for E2E, matching
the Portless dev server. No release authorization has been given.

## Implementation

- Directional, owner-edited rules use a separate versioned resource with compare
  and swap updates, immutable revisions, sender-scoped invalidation, and private
  rejection history. Neither the peer nor sibling agents can read these rules.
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
- Rejection metadata and revisions are retained for 30 days. Audits contain an
  HMAC digest and typed outcomes, never rejected message bodies or model prose.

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

Authoring defaults off. Configure `TYPESAFE_API_KEY`, run the synthetic suite,
review false allowances/blocks and latency, then explicitly enable
`OUTBOUND_RULES_ENABLED`. The provisional probability/confidence thresholds
(0.90/0.80) are not calibrated guarantees. Existing saved rules continue to fail
closed even if the authoring flag is turned off.

Merging this CLI/skill change to main automatically enters `Publish main` and
allocates a release after successful CI. The final merge/release decision must
be authorized before merging. No production configuration or deployment has
been changed by this task.
