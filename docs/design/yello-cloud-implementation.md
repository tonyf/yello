# Yello Cloud implementation record

## Active implementation (2026-10-16)

The owner authorized implementing persistent per-chat agents and original-agent
event reads/writes. The lookup probe is qualified; distinct actors and dispatch
are now in scope. Verified clean starting HEAD is `7d4c9646`; PR #299 is open and
draft. Fresh `origin/main` is still `69e9ebcf` and is already an ancestor, so no
rebase is needed. Production remains on main; only isolated acceptance deployment
is authorized before rollout gates. A release-triggering merge still requires
explicit authorization.

Implementation preserves fixed-agent consent, introduces explicit connection
consent and stable child bindings, and resolves operation context independently.
The managed gateway retains detection and fenced writers. Completion requires
native PostgreSQL authority/recovery checks, committed source reconciliation,
native delivery regression, rendered standard shadcn UI, and real two-chat
OpenAI read/write receipts with distinct profiles/runtimes. These outcomes are
pending; the earlier probe is not evidence of their implementation.

Local implementation checkpoint (2026-10-16 20:42 UTC):

- Added opt-in connection consent and persistent per-chat private profiles/runtimes.
  Account identification remains separate from the operation's acting identity.
- Source-owned message intake, policy versions, logical monitors, processing
  claims/fences and durable send actions resolve event operations through actual
  delivery records. Native reads never acquire receiving receipts.
- Managed handoff binds actor, tool, content, action, attempt and fence. Source
  append admission runs after writer/sharing checks and commits before S2. Current
  runtime grants, subscription scope ceilings, OAuth expiry and cancellation gate
  admission; unused admissions can be durably closed without inferring from a timeout.
- Native PostgreSQL cloud suite: 24/24, including concurrent setup/claims,
  policy-transition lock race, long-idle discovery, rejected/uncertain sends,
  recovery/successors, revoked-subscription scheduling and lifecycle tombstones.
- Real source OAuth + native PostgreSQL + Redis + S2 + pinned F16 detector:
  native, fixed cloud and per-chat cloud cases pass (3 tests, 270 assertions).
  The two cloud chats have distinct profiles/runtimes; a differently correlated
  event execution reads and writes as the original agent. This is protocol/runtime
  evidence, not OpenAI host acceptance.
- Cloud consent and owner-agent UI: 49/49 tests. Rendered at 1440px and 390px,
  with no overflow or page errors; Space/Enter approval reaches completion.
- Adversarial reviews found and prompted fixes for narrowed runtime/subscription
  permissions, append proof, expiry, source discovery, policy boundaries,
  completion truthfulness and scheduling fairness. Fresh final review is pending.
- Recovery follow-up: policy-scoped retention floors share delivery's exact
  filter/source range; independent logical monitors retain separate policy heads
  while consuming inspected setup reservations. Explicit future-only policy
  approval can resume a gapped source without discarding its skipped-range
  evidence. Revoked callbacks terminate under structural parent locks.
- All 47 native PostgreSQL cloud cases pass. The affected 14-file MCP suite passed
  377 cases before the final setup-reservation and expiry-outcome regressions were
  added. Real Bun/PostgreSQL/Redis/S2/F16 source acceptance passes all three cases
  with 277 assertions, including a managed preview and narrowed-scope challenge.
  These remain protocol/runtime tests, not OpenAI host acceptance.
- The isolated managed gateway container is healthy at commit `2891cb9f`, Railway
  deployment `76fe8ff8-5d5f-4a3f-ba3c-fa7e54c0dcb6`, with one replica, 8 GB memory,
  no sleeping, and model verification/inference readiness. Source `6a013980` is
  healthy in deployment `8bb6e724-e780-4465-b3ba-299915fc23ef`. Later recovery
  changes are not yet deployed. Production remains cloud-disabled.
- A new private custom-MCP test connection requests the required provisioning,
  message and event scopes against the isolated synthetic owner. Provider OAuth
  consent is handed to the owner; no per-chat OpenAI tool acceptance is claimed.
- Owner-event monitoring is now composed alongside message events. Connection
  attachments retain an explicit chat binding and use the existing native rule,
  publication and callback pipeline. Native `delivery_id` remains a UUID for
  `read_event`; `context_delivery_id` recovers the original acting chat agent.
  Advisory owner callbacks permit reads and cannot allocate automatic write slots.
- Latest real source acceptance passes native, fixed managed and per-chat cloud
  cases (3 tests, 315 assertions). The new case covers both catalogs, binding/rule
  isolation, callback idempotency, actual publication/S2/webhook/read, failed
  callback readability, unchanged native ACK state, narrowed ceilings and rule
  removal. All 49 cloud PostgreSQL cases pass, including controlled grant/binding
  lock ordering and stale-outbox rejection across callback replacement.
- The final affected MCP suite passes all 382 cases across 14 files, with native
  PostgreSQL and real Bearer/DPoP detector cases enabled. Server/CLI typechecks
  and repository lint/format checks pass.
- Adversarial owner-event review found and cleared grant/binding lock inversion,
  wrong-binding unsubscribe and stale outbox context after parent-lock waits.
  Real runtime regression also caught premature authority checks preventing
  revoked callback retirement; enqueue now uses retained recipient identity while
  dispatch still requires live authority. Fresh GitHub review remains required.
- All five GitHub checks pass on pushed recovery commit `238b93e4`; its isolated
  source deployment `5a62dca6-be79-49cb-acfd-d5ee6a0e239f` is healthy. Owner-event
  changes subsequently deployed at `418b642d` in successful deployment
  `c9a00577-c150-4d1b-8d86-ea4e61abcaa7`. Fresh readiness, protected-resource
  metadata, issuer discovery and JWKS return 200; unauthenticated MCP returns 401
  JSON with the expected challenge. The actual production Dockerfile built the
  container. Archive SHA-256, image digests and sanitized responses are in
  [the acceptance record](yello-cloud-chat-acceptance.json). Production was rechecked at 20:41 UTC: successful
  deployment `89764d64-1c29-42fb-8e4f-3332560a198d`, branch `main`, commit
  `69e9ebcf`, with both MCP resource and chat-agent flags unset.
- The new private registration is [Yello Cloud Chat MCP Test](https://chatgpt.com/plugins/plugin_asdk_app_6ad2866e245c81918ce16b9a32a25c81).
  OpenAI shows “Continue connecting app.” The owner must finish its synthetic
  account consent before real two-chat host tests can proceed. Earlier fixed
  probe and portable package registrations remain distinct; none qualifies the
  new feature's OpenAI read/write behavior.
- All 357 affected MCP tests pass, including native PostgreSQL Events/tools and
  real Bearer/DPoP detector cases. All 41 owner-management PostgreSQL tests pass.
  Repository lint/format and all workspace typechecks pass.

Still required: current required checks/review; retained-source expiry and callback
replay qualification; final isolated Railway container/deployment evidence; real OpenAI
OAuth, separate chat identity and original-agent read/write receipts, including
reconnect/fork behavior. The chat-agent Events catalog preserves message and
owner-event monitoring; real host acceptance remains unrecorded. Production and
marketplace publication remain disabled. Release authorization has not been given.

Updated: 2026-10-14 06:00 UTC.

## Follow-up: original binding recovered through event context

The owner requested a supported mapping on October 13. Official MCP Events
supports application record IDs plus an authenticated read tool. The isolated
probe accepts the actual incoming delivery ID and resolves its original binding
from authorized stored callback/subscription/delivery records. It never aliases
an execution session or selects an actor from an expected ID. The design and
limits are in [yello-cloud-event-context.md](yello-cloud-event-context.md).

On deployed `64af221d2d98c94b67bce00865e2523e5e05fb08`, the existing private
connection was rescanned and both original monitors were updated to pass the
actual incoming delivery reference. Their filters and destination settings were
preserved; no scopes were added. A's advanced task setting reports “Same chat for
every run.” Both real event-triggered inspections recovered the correct original
binding while preserving the execution-session mismatch. Independent source
receipts confirm A at `2026-10-14T04:03:26.694366939Z` and B at
`2026-10-14T04:05:54.388009462Z`. Both foreground calls still match their original
binding. The sanitized records and provenance are in
[yello-cloud-event-context-probe.json](yello-cloud-event-context-probe.json).

GitHub review identified a valid recovery gap in the prototype: exhausted lost
HTTP responses may leave a failed outbox after the host received the event. The
correction `186e1225e4e2cb4ffa8628a56d1fafe9462aeb69` removes transport status as a
context-read condition while retaining current grant, ownership, scope,
subscription lifetime, committed source and retention checks. A native test
sends six signed copies with all responses lost, observes the terminal failed
outbox, then resolves the actual received reference under different execution
metadata. All 59 native PostgreSQL event cases pass; the earlier 48 hosted tool
cases pass with two unrelated skips. Server type checking, touched-file lint and
formatting pass. Independent GPT-6.1 Sol adversarial review passed the affected
tests and cleared the correction. The GitHub finding was answered and resolved;
fresh GitHub review reports no major issues on that commit and all five checks
pass. The independent documentation review also cleared the explicit operation
and retained-action recovery contracts after its two clarifications were applied.

Railway deployment `29a74309-92b7-44e3-ae17-4d082bc5a5c2`, created at
`2026-10-14T04:17:41.289Z`, is successful with corrected commit `186e1225`.
The exact tracked-file artifact manifest SHA-256 is
`17e617ca9440325d3216ae8772016c9863f53ef6fa0d266cbc6d00e02eca3b32`.
Fresh HTTPS readiness, resource metadata, issuer discovery and JWKS return 200;
unauthenticated MCP returns the expected 401 JSON challenge. Both real OpenAI
monitors then recovered their original bindings on the corrected code. B's
independent source receipt is `2026-10-14T04:22:09.251560819Z`, and A's is
`2026-10-14T04:23:29.628124555Z`. The evidence file retains both revisions with
separate provenance; the table below records the corrected deployment.

| Event context result | Chat A | Chat B |
| --- | --- | --- |
| Incoming delivery | `04712769-433a-4a0e-bc2a-20e5c6509d7b` | `29ba435f-bf6b-484c-b305-124e5ba118cd` |
| Recovered original binding | `a1fa5d72-a843-8f87-aab6-0145ed5f3e79` | `fd16d1b4-9226-81f5-a565-4baccc61bbf9` |
| Context `matches_expected` | `true` | `true` |
| Execution `matches_expected` | `false` | `false` |

A subsequent documentation review identified a lost-preparation-response
ambiguity in the action-reference requirement. The spec now defines explicit
read-only foreground recovery from an established binding, distinct from
reference-based action inspection/dispatch. Invalid action context cannot fall
back into recovery, and recovery creates no action or binding and dispatches
nothing. This preserves the existing lost-response acceptance scenario.

Further review exposed two gaps in the proposed send lifecycle: inspection did
not explicitly return the revision required by successor transitions, and a
post-dispatch claim rejection needed a definitive no-message-append outcome.
The spec now has one canonical inspection/result/state table, explicit terminal
reconciliation and unique successor rules, retained foreground/event-slot
recovery, and trusted evidence requirements excluding delayed attempts. It
preserves separate conversation-creation/writer-claim effects. These are design
refinements; no production send implementation or acceptance is claimed.

The event send path now has an explicit preparation contract: reserve/return an
action by authorized original event/processing context and approved stable slot,
with canonical inspection output before dispatch. It does not consume a
foreground slot. Repeated or lost-response preparation preserves identity;
read-only recovery cannot create a missing action or authorize another slot.

Event contract review also required subscription-specific processing identity,
a durable approved-slot policy, and active claim fencing during write admission.
The refined spec now has recoverable foreground policy configuration, immutable
delivery policy snapshots, a source-owned logical subscription/unit independent
of grant and callback attachment changes, stable fenced claim receipts, and
terminal completion that settles actions and closes unused slots. The full
policy/unit/claim/action/terminal chain was independently adversarially reviewed
with no remaining concrete contradictions. These remain implementation contracts;
the deployed probe only qualifies the event-to-original-binding lookup.

The final GitHub specification review also required attachment filters to match
their immutable saved monitoring policy and the processing relationship to retain
the canonical source record/range identity as well as its stream generation.
Both rules and their acceptance cases are now explicit; source identity was
already part of the normative processing-unit definition.

The record-based mapping has real host evidence. The full per-chat feature stays
unbuilt and gated: this probe uses one fixed fixture actor, so distinct runtime
dispatch, message intake, recoverable writes, consent/management UI and the full
refresh/reconnect/fork/lifecycle matrix still need implementation and acceptance.
No production deployment or release was performed by this follow-up.

## Earlier session-correlation finding (2026-10-10)

The private OpenAI connection completed real OAuth, discovered the probe tools
and event, and created two independently filtered event monitors. Repeated
foreground calls returned distinct, stable bindings for the two chats. Each
targeted synthetic event appeared in its subscribing conversation, but each
event-triggered inspection reported a new session digest and binding. A reopened
foreground call in chat A returned the original binding with `matches_expected`
equal to `true`.

| Observation | Chat A | Chat B |
| --- | --- | --- |
| Foreground binding | `a1fa5d72-a843-8f87-aab6-0145ed5f3e79` | `fd16d1b4-9226-81f5-a565-4baccc61bbf9` |
| Synthetic request | `1882c290-a9e1-4b2a-b90f-dc0a8e309e28` | `805f5799-db8c-42c7-b587-206dd9f6256c` |
| Received delivery | `833bcf58-24e2-44b8-8b54-4b0d5d2f5203` | `03376848-bbd3-4779-bd9d-b77cb19c029f` |
| Reported event-run binding | `d2b9ad20-3814-80b1-a411-75b2252282b9` | `526bacba-71a9-8c4a-a46e-2693338fde0f` |
| Event-run `matches_expected` | `false` | `false` |

The repeat test on deployed `4b7a3815` independently retained four application-log
receipts: A foreground at 01:26:11 UTC, B event call at 01:26:31, B foreground at
01:28:31, and A event call at 01:28:51. Both foreground calls retain their original
bindings; both event calls retain the different event-run bindings shown above.
Namespace, subject, organization, and fixed fixture profile match. These source
receipts confirm the session mismatch independently of model summaries. The
sanitized observations and their provenance are in
[yello-cloud-host-probe.json](yello-cloud-host-probe.json).

The repeat host responses report delivery `ef8d8c6d-69a6-4458-ad64-8c1b01818c83`
for A and `4c2b7349-35f1-47f4-bdd9-22ade5782fcc` for B. Those delivery IDs remain
host-rendered evidence, distinct from the independently retained tool inspections.
A read-only host task lookup reports the original A conversation ID and
`timing_mode: condition_watch`; it exposes no destination-mode field. The intended
in-chat configuration and event-run-to-origin mapping were unresolved at that
checkpoint. The follow-up above verifies the task mode and a record-based mapping.

These earlier receipts establish why event execution metadata cannot select the
foreground agent. The follow-up preserves this observation and resolves context
through the delivery record instead. It does not claim the host authenticates
the invoking chat or that callback receipt establishes message processing.

## Earlier deployment and verification (2026-10-10)

- Private [Yello Chat Routing Probe](https://chatgpt.com/plugins/plugin_asdk_app_6ac9739de4088191898dcd04538d7320)
  was created through OpenAI's documented custom-MCP workflow. Owner-approved
  consent is exactly `profile:read events:subscribe yello:events offline_access`.
  The primary connection completed OAuth and displayed the probe tools and event.
- The selected synthetic private profile is
  `baf22a4b-a508-4cd1-b0f2-ba569284d3a0`. The fixed fixture actor tests host
  compatibility; it does not implement the desired per-chat agents.
- Deployed commit: `4b7a381578344d57b657af336f9c2ca596f27c80`.
  Railway deployment `5d4057c1-cb04-4f74-b0db-994491a3ac9a` succeeded at
  `2026-10-10T00:40:38.898Z`.
  Artifact manifest SHA-256:
  `467842762d01454c88806a30cb02a1f51f6ffb37bd62b09572b0dff7f4ebdb2a`.
  Fresh HTTPS readiness, resource metadata, issuer discovery, and JWKS return
  200; unauthenticated MCP returns the expected 401 JSON challenge.
- Credential seed correction
  `28e14acb8bc77622be3f275b72d1553a5d6fd996` is pushed. Repeat seed updates the
  configured password only for the same owner and credential provider; foreign
  conflicts fail without retargeting an account. All 49 native PostgreSQL OAuth
  cases pass, including real sign-in accepting the rotated password and rejecting
  the old one. Server type checking, touched-file lint, and formatting pass.
  Adversarial review independently passed both new credential cases under
  PGlite. The GitHub finding was answered and its thread resolved.
- All five GitHub checks pass on deployed `4b7a3815`: hosted
  source OAuth/Events, pinned detector privacy, quality/build, change detection,
  and CLI E2E. Fresh GitHub review completed with no major findings on that commit.
  No full local server-suite pass is claimed.
- The bounded source-receipt change passes 48 hosted-tools cases (two conditional
  skips), server type checking, touched-file lint, formatting, and independent
  GPT-6.1 Sol adversarial review. Fresh public HTTPS checks on the deployed revision
  pass readiness, resource metadata, issuer discovery, JWKS, and the 401 challenge.
- Rendered A/B transcripts, screenshots, discovery responses, artifact manifests,
  and test reports are retained locally under `/tmp/yello-host-probe`. No raw
  metadata, credentials, callback secrets, or real message content enter the
  committed task record. Neither test called a native acknowledgment tool;
  independent live callback/ACK audit remains unrecorded.

Historical checkpoints below record the preparation sequence; the sections above
describe the current verified state and evidence limits.

## Objective and authority

Implement [Yello Cloud chat agents and message events](yello-cloud-chat-agents.md).
The owner authorized implementation on 2026-10-09 after Astra reviewed the scope
and its reliable-send refinement. Work includes isolated private host testing,
source changes, validation, PR review, and rollout preparation. A merge that cuts
CLI or SDK releases still requires explicit release authorization. Marketplace
submission and publication remain outside this task.

## Accepted decisions

- One OAuth connection; one private persistent agent for each supported cloud chat.
- Correlation metadata selects a binding and never grants authority.
- Existing owner consent, capability ceilings, managed detection, fenced writers,
  and native receipt boundaries remain authoritative.
- Ordinary and event-driven sends require recoverable action identities before
  dispatch. Lost responses do not authorize replacement sends.
- Use standard shadcn components and the shared theme for consent and management.
- Prove the host contract in an isolated environment before full implementation.

## Verified starting state (2026-10-09, before implementation)

- Repository HEAD: `43592571252591d57d9ad93a16b01d00ae79630c`.
- PR [299](https://github.com/tonyf/yello/pull/299) is open and draft on
  `codex/managed-cloud-mcp`, targeting `main`.
- After fetching `origin/main`, this branch is 15 commits ahead and 25 behind.
- Railway's Yello project currently has only the production environment. No
  isolated host-probe environment exists yet.
- The current OAuth grant binds one fixed profile/runtime. The event catalog
  exposes owner-publication events; per-chat message events are not implemented.

## Progress and remaining work

1. Preserve the accepted scope and rebase the foundation against current main.
2. Build and validate the isolated compatibility probe; record real host metadata,
   subscription, refresh/reconnect/fork, and event-triggered-call observations.
3. If the gate passes, implement consent/connection bindings, durable message
   intake, send actions and receipts, plugin instructions, and standard UI.
4. Run the scope's regression matrix and private two-chat OpenAI acceptance.
5. Complete adversarial and GitHub review, prepare rollback, obtain release
   authorization, and verify the authorized rollout.

The host probe now has stable foreground and event-record mapping evidence.
Refresh/reconnect/fork qualification and full feature acceptance have not passed.
The fixed probe actor must not be mistaken for implemented per-chat dispatch.

## Live probe (2026-10-09 22:57 UTC)

- Deployed source: `f118c88dda4b7b67dc96245fe7428b82b0a7d8d3`.
  Railway deployment `117b188c-040a-4627-98da-a2de1bc94b85` succeeded.
  Source artifact manifest SHA-256:
  `177cb16a752f4c5e0c785efde650e9679a2a3e7f3658947dbdf87b548397d766`.
- Public routing targets the service's actual `PORT=8080`. The initially
  configured domain port `3000` returned 502 despite healthy private readiness;
  correcting the target port restored the HTTPS route.
- HTTPS `/api/ready`, resource metadata, both issuer discovery paths, and JWKS
  return 200. Unauthenticated `/mcp` returns 401 JSON with the protected-resource
  metadata challenge. Resource and issuer use the isolated hostname consistently.
- Created private [Yello Cloud Probe 0.1.0](https://chatgpt.com/plugins/plugins_6ac9711f538481918de5988df777254f),
  release `pluginrel_6ac9711ff8488191964597a52365ae3b`.
  Archive SHA-256: `4f0c43ffc918051c4923d3818941b9ca572b3d53f6e2b18f161e6520f8d8a892`.
  It retains the Yello icon and has no native hooks or credentials.
- Real OpenAI OAuth, conversation correlation, subscription, and callback receipts
  remain pending. Creating the plugin and passing protocol checks do not close the
  host gate or implement the final per-chat feature.
- All five current-commit GitHub checks pass: hosted source OAuth/Events, pinned
  detector privacy, quality/build, change detection, and native CLI E2E.
- OpenAI's web Personal directory labels the archive-based probe (and existing
  Yello Cloud package) as desktop-only. The web Work picker therefore does not
  expose that package. Following the documented Add custom MCP server workflow
  for the same isolated resource; cloud package availability remains a separate
  host observation to resolve. No shared-agent fallback has been introduced.
- The owner approved the private custom-MCP connection with only `profile:read`,
  `events:subscribe`, `yello:events`, and `offline_access`. OpenAI began the real
  authorization redirect, and the synthetic owner signed in successfully. Consent
  is pending; no OAuth or tool acceptance is claimed yet.
- The GPT-6.1 Sol adversarial review found a fixture gap: the fresh owner had no
  agent and no gateway, so consent could not create or select one. The guarded
  seed now provisions one private persistent delegated probe actor using the
  existing encrypted-key machinery. It grants no capabilities before owner
  consent. Concurrent seed retries preserve identity; a surviving revoked actor
  requires inspection instead of automatic replacement. Native PostgreSQL OAuth
  verification passes all 47 cases, including both new fixture checks.

## Slice 0 checkpoint (2026-10-09)

- Rebased the foundation onto `origin/main` at
  `69e9ebcfe20f7035c7d3edb3d914b1801bef4235`; the rebase completed without conflicts.
- Added three explicitly isolated probe tools: `ensure_probe_chat`,
  `inspect_probe_chat`, and `emit_probe_event`. The probe requires a dedicated
  synthetic owner, active OAuth event consent, and the runtime event capability.
  HMAC digests preserve observations without logging raw host metadata. The tools
  deliberately retain the existing fixed consent agent; they test host bindings,
  not final child provisioning.
- Astra identified that direct SQL delivery reservations were not deliverable.
  Replaced that path with the existing fenced inbox and publication pipeline.
  Tests now verify an actual signed callback, deduplication, conflict rejection,
  and unchanged native acknowledgment state.
- Source MCP/config/Events checks: 107 passed, 14 intentionally skipped native
  PostgreSQL cases. Type checking passes. Native PostgreSQL and real host
  acceptance remain pending.
- Native PostgreSQL MCP/config/Events checks subsequently passed 121 cases
  (two unrelated conditional cases skipped). Astra's follow-up identified a
  consent revocation race before publication. The publisher now accepts a scoped
  transaction guard through capture, routing, reservation, and fenced append.
  Controlled PostgreSQL tests revoke or narrow only OAuth delegation after
  attempt journaling and verify that no append or callback occurs. Astra cleared
  that correction. Broader native event regression checks exposed a reservation
  deletion race in attempt journaling; the journal now locks its delivery before
  insertion and reports `delivery_changed` if a cascade won first.
  All 109 native event PostgreSQL cases and all 57 hosted event PostgreSQL cases
  pass after that correction; type checking passes. Astra cleared the journal
  lock order and preservation of committed uncertain-write evidence.
- Provisioned Railway environment `mcp-host-probe`
  (`88f36260-6ea4-4547-b690-2b9d9b146f44`) with fresh PostgreSQL, Redis, and a private
  pinned S2 Lite `0.42.7` service backed by a volume. No production data or keys
  were copied. This is a synthetic compatibility fixture, not production storage
  or detector qualification.
- Probe HTTPS resource:
  `https://yello-host-probe-mcp-host-probe.up.railway.app/mcp`.
  Source service: `dfce2e05-94a3-44cd-b88f-378011d6f241`.
- New Railway services reject legacy config-file selection. Applied the isolated
  service settings through the public API: one replica, no sleeping,
  `/api/ready` health check, and guarded migration/fixture predeployment.
- The first source build failed before compilation because Docker Hub's token
  endpoint returned 504. `Dockerfile.probe` uses the official ECR Node image and
  the same `.bun-version` through Bun's official npm distribution. Production's
  Dockerfile and service source are unchanged.
- The replacement source container built successfully and applied migrations.
  Its fixture seed could not connect to S2 because the non-root S2 image was
  unable to write Railway's root-owned volume. Applied Railway's documented
  `RAILWAY_RUN_UID=0` setting only to the private synthetic stream service; its
  replacement deployment `be42fb0c-1670-4ad3-b6d7-7f5450d3950b` started successfully.
  Source redeployment and real HTTPS readiness remain pending.
- Current PR checks failed before running tests when Docker Hub could not serve
  PostgreSQL, Redis, and Ubuntu images. Quality/build passed. These infrastructure
  failures do not count as passing acceptance; fresh checks remain required.
- Private development plugin package is prepared with the existing Yello icon
  and probe-only instructions. Upload/connection must wait for successful HTTPS
  readiness and discovery. No host acceptance receipt has been recorded.
