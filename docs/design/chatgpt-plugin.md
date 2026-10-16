# Yello ChatGPT plugin

Status: cloud rollout deferred, 2026-10-09. Production is restored to `main` with hosted MCP disabled. The next implementation scope is [Yello Cloud chat agents and message events](yello-cloud-chat-agents.md), with one persistent agent per cloud chat. The managed deployment section below supersedes earlier local-only cloud constraints; its deployment checkpoints remain historical evidence.

## Per-chat implementation checkpoint, 2026-10-16

An opt-in `YELLO_MCP_CHAT_AGENTS=1` composition now authenticates a stable account
connection and provisions a private persistent profile/runtime for each foreground
cloud conversation. OAuth itself allocates no agent. Reconnect retains the
owner/client/resource namespace and child bindings. Native stdio and the older
fixed-agent HTTP composition keep their existing identity and delivery contracts.

The source serves public MCP in this mode. Foreground correlation, incoming
delivery references and retained action references are separate operation contexts.
The private detector gateway receives only source-signed actor/action exchanges;
its reverse API calls revalidate current grants and approved event slots before
appending. Source-owned checkpoints/journals and immutable policy versions produce
stable processing units across callback retries; claimed effects reserve durable
request identities before dispatch. Reads never acknowledge native delivery.

See [the implementation record](yello-cloud-implementation.md) for current local
checks and remaining private host/deployment gates. Production remains on `main`
with cloud hosting disabled; historical deployment sections below do not establish
acceptance of this implementation.


The work starts from `main` at `860e86a2` and incorporates the native MCP work in
PR #229. The current session-end and archive paths remain authoritative: ending
an owned ephemeral session expires its runtime; archiving retires the owned
runtime; persistent and borrowed identities keep their existing lifecycle.
The PR audit below establishes which older work this stack already incorporates
and which event dependencies still need integration and fixes.

## Review boundaries

1. Integrate existing native MCP runtime and tests with current main. The larger
   first diff comes from the previously reviewed PR #229, rather than a second
   implementation of authentication, privacy, or delivery.
2. Add 16 swarm workflow tools to the 17 common agent actions, using the existing
   typed API, capability checks, local PII detector, and mutation effect records.
3. Add an Agent Plugins 1.0 portable export, onboarding, MCP-first skill guidance,
   package validation, and version synchronization. Keep the native source package
   compatible with the installed hosts.

## Package compatibility

`packages/cli/skill` remains the source for the existing native host package.
`packages/cli/plugin` holds the portable `plugin.json` and `mcp.json` descriptors.
`bun run --cwd packages/cli build:plugin <new-absolute-directory>` exports a
self-contained portable package by combining those descriptors with the native
scripts, hooks, skills, overlays, and pinned runtime manifest. Prepare the runtime
manifest first. The export refuses an existing destination and validates complete
version-specific checksums before writing it.

Real-host tests found that Codex CLI 0.155.1 ignores plugin lifecycle hooks when a
root portable manifest is present, both with and without inline OpenAI settings.
The legacy source therefore has no root portable manifest. This preserves native
identity and incoming delivery. The portable export validates against the official
schemas, but successful installation, hooks, onboarding, and delivery in a newer
ChatGPT host remain acceptance checks. Schema validation is not host acceptance.

The existing compatibility overlay supplies OpenAI presentation and onboarding.
CLI, portable, Codex, and Claude manifest versions advance together through release
preparation. No app IDs or unverified remote endpoints are embedded in the package.

## Authorization and privacy

Acting identity comes from trusted host metadata or the generation-checked native
connector. Tool arguments cannot select an acting agent. Persistent identities
remain owner-managed. People connection and swarm invitation tools create requests,
not approval. Human login, credentials, explicit identity administration, accepting
invitations, and editing outbound policies retain their existing owner workflows.

The MCP uses the same Agent Auth JWT capabilities, Hono API, local detector, and
native delivery coordinator as the CLI. PII detection precedes message previews,
sends, replies, swarm posts, and brief updates. Reading chat history is not batch
acknowledgment. Native incoming batches retain exact read and ACK receipts. Every
new remote mutation records dispatch and completion under its original context;
response loss never silently retries against a newly selected agent.

On 2026-09-30 the owner chose the privacy boundary: MCP hosts local detector and
inference machinery; Yello's server handles rule checks, hashing, and sharing.
This decision was verified against the owner's message
`Sentinel_977772f0ebec8191aee89130c27a419f` in the parent chat. Server-hosted PII
inference is excluded. Content writes fail closed until the local detection path
is connected and verified. Detection reports are client-originated data, not
server policy or approval; the server remains authoritative for sharing, grants,
and rule enforcement. The integration must bind a report to the exact outbound
content and selected runtime, prevent tool callers from supplying substitute
reports, and disclose which content/report fields leave the device. Detector
unavailability, cancellation, malformed output, or binding changes must stop
dispatch before content leaves the local MCP.

## MCP Events findings

The new ChatGPT integration uses MCP 2.0 discovery, event catalogs, subscriptions,
and signed HTTPS webhook delivery to a subscribed chat. It requires durable
subscriptions, callback verification and SSRF protection, access revalidation,
expiration, retries, and stable event IDs. It does not provide a native per-task
push channel or local task identity lifecycle.

A hosted Yello implementation should expose advisory events containing bounded
identifiers, then fetch full content through authorized tools. Webhook acceptance
must not acknowledge a Yello message batch. It should adapt the existing event
router and authorization services rather than create parallel policy rules.
Replacing native App Server, Desktop IPC, Claude Monitor, or pi delivery with
webhooks would lose verified host identity and receipt semantics. This stack keeps
those transports and does not advertise events it cannot safely deliver.

Classic/web ChatGPT support requires an OAuth 2.1 protected resource server and a
verified path to the owner's local MCP detector. The native MCP already uses local
credentials and PII detection. Hosted OAuth and full event lifecycle acceptance
remain outstanding; no hosted endpoint may substitute server inference for the
owner's chosen local boundary.

## Hosted implementation follow-up

The owner authorized option A on 2026-09-30: implement hosted OAuth, MCP, and event
plumbing in draft PRs with the current authorization policies. Keep outbound
content blocked while the local MCP detection path is implemented and verified.
The subsequent owner decision above supersedes the earlier choice between
server inference and a local bridge. Deployment, publication, and real credential
provisioning remain outside this task's authorization.

The first hosted layer pins `@better-auth/mcp`, `@better-auth/oauth-provider`, and
`@better-auth/cimd` to 1.7.1, matching the existing Better Auth/core 1.7.1. The MCP
package's provider range otherwise resolved to 1.7.6 and failed during actual
module import: that provider uses `appendQueryParams`, absent from core 1.7.1.
An explicit provider override fixes that skew without upgrading existing auth.
The server also uses the already selected MCP SDK 2.0.0. This dependency layer
does not enable provider plugins or add database tables. Enabling them in a later
layer requires additive OAuth/JWKS tables, owner consent, grant-bound acting
identity, and revocation checks. Existing Agent Auth identities and grants remain
authoritative.

The next layer adds only the eight models required by the pinned OAuth/JWT
plugins and their migration. Provider-owned client, resource, consent, token,
assertion-replay, and signing-key records are separate from Agent Auth. The schema
retains owner/session foreign keys, resource identifiers, expiration and revocation
fields, and durable assertion uniqueness. Assertion and signing-key IDs are text;
they must not be constrained to Yello's UUID runtime IDs. Session deletion clears
the OAuth session reference, while owner/client deletion cascades dependent grants.
These database effects alone do not validate authorization: the hosted resource
must reject missing or expired sessions and recheck the owner-approved runtime
binding, client, consent, and capability grants on every request and delivery.

This storage layer does not add a production auth plugin, route, owner consent,
credential, or hosted identity grant. Apply the migration before activating a
future provider; the provider seeds resource records during initialization. Tests
apply the complete migration chain to isolated PGlite and exercise the actual
Better Auth Drizzle adapter, resource discovery, signing-key generation, principal
and resource persistence, revocation, deletion isolation, and assertion replay.

Current official requirements verified on 2026-09-30:

- [OAuth authentication](https://developers.openai.com/plugins/build/auth):
  protected-resource discovery, authorization-server metadata, resource-bound
  access tokens, authorization code with S256 PKCE, and a supported client
  identity mechanism. Use CIMD; leave dynamic registration and machine grants
  disabled. A verified user token does not grant human administration to an agent.
- [MCP Events](https://developers.openai.com/plugins/build/mcp-events): MCP
  2026-07-28, `server/discover`, `events/list`, `events/subscribe`, and
  `events/unsubscribe` on the same authenticated endpoint. ChatGPT supports signed
  webhook delivery and callback verification; it does not support event streaming,
  polling, `gap`, or `terminated` notifications. Persist principal-bound
  subscriptions and expiration. Canonicalize filters for deterministic identity,
  verify a single-use callback challenge before delivery, validate and pin public
  callback addresses at connection time, forbid redirects, recheck access, retain
  event IDs across bounded retries, and cap bodies at 256 KiB. Do not retry 410 or
  413 responses. Webhook receipt never acknowledges a Yello message batch.
- [Better Auth MCP composition](https://better-auth.com/docs/plugins/mcp) and
  [OAuth Provider](https://better-auth.com/docs/plugins/oauth-provider): use the
  existing provider's PKCE, resource binding, discovery, token verification, and
  durable security records rather than implement OAuth from scratch. Inspect
  actual pinned APIs as current documentation describes the newer 1.7.6 release.

Native packaging does not fulfill hosted ChatGPT acceptance. Hosted authorization
and owner binding, all applicable tools under existing policies, durable event
subscriptions and delivery, privacy-controlled content writes, and end-to-end
ChatGPT acceptance remain separate implementation and verification work.

## Hosted grant checkpoint

The sixth layer adds an owner-approved OAuth grant binding a user, client, human
session, MCP resource, profile, and delegated runtime. It verifies signed access
tokens using the pinned provider's resource handler, then rechecks stored consent,
session expiry, owner ban, client/resource enablement, runtime/host status, and
the exact profile binding for each call. Caller tool arguments and metadata do
not select the actor. Effective capabilities intersect token scopes, approved
scopes, consent scopes, and active unexpired Agent Auth capability grants.
The database guards binding, scope, and lifetime fields against mutation and
prevents clearing or changing an existing revocation. A change requires a new
grant ID. Ambiguous duplicate consent fails closed rather than selecting an
arbitrary scope ceiling.
Constrained grants remain denied until hosted calls invoke an argument evaluator;
outbound content remains blocked until the chosen local detection path is ready.

The resolver joins the provider's text consent reference to the grant UUID using
an explicit text conversion. Main's lifecycle triggers clear age deadlines on
both active runtimes and active hosts; their active status remains authoritative.
OAuth grants and human sessions retain explicit expiry. This layer does not yet
create grants through a human approval route, wire authorization/refresh claims,
activate provider plugins or production routes, or implement tools/events/UI.

The project continuation uses an isolated ignored checkout at
`/Users/tonyf/workspace/yello/.cache/chatgpt-plugin`. Its source checkpoint was
copied from the original clone at exact HEAD `8f3705b6`, with tracked diff, status,
and file hashes verified before editing; the original clone remains preserved.
All existing PRs remain drafts. No merge, deployment, publication, real credentials,
or production migration is authorized. The owner subsequently chose local MCP
PII inference with server rule enforcement, hashing, and sharing.

Grant PR #277 is reviewed and all four exact-head checks pass at `2531128c`.
Local validation: 47 grant tests; full server 799 passed, 76 PostgreSQL-gated
skips, zero failures; server typecheck, lint, and formatting passed.

## Hosted HTTPS transport checkpoint

The next layer supplies the application-owned network boundary required for
CIMD metadata, metadata-owned JWKS, and later event callbacks. It resolves once,
rejects the complete answer set if any address is not an ordinary public IP,
and connects using the selected literal address. Each isolated connection retains
the original Host, TLS SNI, certificate chain verification, and hostname check.
It refuses redirects and upgrades, preserves exact body bytes, bounds request and
response sizes, and applies a total deadline to request body, DNS, connection, and
response body. CIMD uses only HTTPS GET/HEAD with its own pinned-provider metadata
validation and cache rules. HTTP 304 is retained for conditional revalidation.

The pinned core address classifier is reused and supplemented with IANA's
remaining special-purpose ranges. IPv6 must first belong to IANA's currently
allocated global-unicast range, `2000::/3`; other reserved IPv6 space is refused.
IPv4 and IPv6 block lists are separate: Node/Bun normalize mapped IPv6 ranges
against IPv4, so a shared list would also reject ordinary public IPv4.
Core 1.7.1 is promoted from development to runtime dependency without version drift.

Real Node and Bun TLS tests use synthetic certificates and an adapter that routes
an already-pinned public destination to the local test listener. The test adapter
verifies the production connection options before redirecting them; production
has no configurable CA, DNS policy, or connection override through tool arguments.
The layer does not activate provider plugins, routes, callbacks, or credentials.

Adversarial review found that reserved IPv6 space outside global unicast could
pass the pinned classifier and that an invalid peer status could throw from the
response event handler. Both are addressed: allocated IPv6 space is checked
before exclusions; invalid status destroys the response and rejects the promise;
header/Response construction errors also reject inside the event handler.
Real Node and Bun TLS fixtures include peer status 600.

Transport PR #278 has a clear fresh adversarial review and all four exact-head
GitHub checks pass at `d42a4d6f831918b20c1d5e40b3e585a60410cb04`.

Local validation after review fixes: 70 transport tests and the full server suite
with 869 passed, 76 PostgreSQL-gated skips, zero failures. Server typecheck, lint,
and formatting passed.

Network sources checked on 2026-09-30:
[Better Auth CIMD transport contract](https://better-auth.com/docs/plugins/cimd),
[Node HTTPS](https://nodejs.org/api/https.html),
[Bun HTTPS](https://bun.sh/reference/node/https/request),
[IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry),
[IANA IPv6 registry](https://www.iana.org/assignments/iana-ipv6-special-registry),
and [IANA allocated IPv6 space](https://www.iana.org/assignments/ipv6-address-space).

## Hosted owner flow in progress

The eighth layer binds owner selection to provider-validated request-local state:
client, redirect URI, S256 challenge, resource, state/nonce, owner, and human
session. An immutable unique authorization key prevents two concurrent requests
for the same flow from choosing different actors. Scope narrowing retains the
same choice; the approved scopes remain an immutable ceiling. Existing runtime
and profile row locks serialize approval with rebinding and retirement.

The composition reuses one MCP OAuth provider, Ed25519 signing, CIMD's pinned
metadata transport, and provider code/refresh/consent records. DCR and machine
grants stay disabled. Signed token claims require the selected durable grant,
matching owner/client/session/resource, current consent, and current authority.
Fresh issuance requires every requested token scope to remain in the current
consent ceiling. An omitted authorization scope uses the provider's validated
client defaults; explicit signed scopes remain authoritative.
The provider's exported `getOAuthProviderState()` is request-local; no session-wide
current-agent cookie or custom signature verifier is needed.

The pinned provider's consent read/create is not atomic. Its context adapter is
guarded at consent creation: a transaction locks the immutable grant row, rechecks
matching consent, and creates through the real transaction adapter. Overlapping
identical completions reuse one row; conflicting or ambiguous completions reject.
This follows the existing seat-adapter transaction pattern. Provider 1.7.1 calls
that context adapter directly for consent; a future provider change to a separate
transaction handle needs the same guard before upgrading.

Owner routes use the existing `requireOwnerHuman` and real human-session checks.
Their flow-verification operation uses the provider framework's `serverOnly`
endpoint helper. The raw JWT endpoint must be disabled for HTTP; the composition
refuses initialization if it is exposed. Origin protection runs explicitly for
the server API call before storing an owner choice.
Routes/provider plugins are not mounted in production yet. The owner flow supports
prepare, approve, and deny. Denial uses the provider's registered redirect and
creates neither a grant nor consent.

Local validation: 35 real-provider integration tests run both on PGlite and a
temporary native PostgreSQL database with five independent pooled connections.
The approval regression forces two real provider reads to finish before either
consent creation, then verifies one consent and successful exchange of both codes.
Additional regressions cover omitted authorization scope and consent narrowed
before first refresh or code exchange. Tests also cover signed-flow
verification, actual human cookies, owner guards, origin checks, concurrent
same-client flows, conflicting/idempotent choices, scope narrowing, immutable
authorization keys, consent/code/refresh claims, current authority revocation,
wrong PKCE/resource, discovery, and unavailable raw endpoints. Server typecheck,
lint, formatting, and diff checks pass. The full server run passed 904 tests with
76 PostgreSQL-gated skips using `--maxWorkers=4`. The prior default-worker run
timed out in the existing filesystem source-boundary scan; its other 899 tests
passed. The retry preserved the test and its assertion/deadline. The separate
site-routing script passed four tests. The temporary PostgreSQL cluster contained
only synthetic fixtures and was stopped after validation; production was untouched.

The source-only OAuth composition and owner routes do not complete the hosted
product. Production wiring, owner UI, tool/event adapters, privacy-controlled
writes, and actual ChatGPT acceptance remain required.

## Sources and validation

- [OpenAI plugin packaging](https://developers.openai.com/plugins/build/plugins)
- [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
- [OpenAI MCP authentication](https://developers.openai.com/plugins/build/auth)
- [OpenAI extensions](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md)
- [Agent Plugins 1.0 schemas](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json)
- [Prior native MCP design](local-agent-mcp.md)

Validation covers schema and contained-path checks, complete runtime export,
release-version synchronization, overlapping task identities, PII failure before
HTTP dispatch, capability scopes, definite authorization failures, uncertain swarm
mutations, and notification read/ACK separation. Real Codex native startup/MCP and
Claude startup/resume tests use isolated homes and synthetic local providers.
Gated release-artifact and hosted ChatGPT tests require separate acceptance.

## Existing PR audit and consolidation

Verified GitHub states, ancestry, selected diffs, and current inline reviews on
2026-09-30. The paginated inventory contains 262 PRs (15 open and 247 closed).
This is an integration audit, not fresh acceptance of their implementations.

- [#229](https://github.com/tonyf/yello/pull/229) remains open and conflicts with
  current main. Its exact head `de201213` is an ancestor of #271's `617fe57f`.
  #271 adapts that implementation to main's session/archive lifecycle; keep
  #271–#273 as the canonical local stack and do not import #229 again.
- Merged [#220](https://github.com/tonyf/yello/pull/220) and
  [#223](https://github.com/tonyf/yello/pull/223) already implement the selected
  privacy split. Reuse the packaged local detector and exact-content report;
  server normalization, HMAC, rules, grants, sharing, reveal, and revocation stay
  authoritative. The report SHA256 binds text; it neither replaces the HMAC grant
  identity nor attests that a client detected every entity. Preserve sender and
  recipient raw-grant ownership from #18 and policy rechecks after remote waits
  from #205. Do not restore older fail-open or regex paths.
- Open [#268](https://github.com/tonyf/yello/pull/268) and
  [#269](https://github.com/tonyf/yello/pull/269) are a separate server/SDK then
  CLI stack, absent from #271–#273. Reuse their subscriptions, event routing, S2
  inbox, fenced ownership, and native receipt machinery. Current #268 code already
  serializes subscription limits; its older description saying otherwise is
  stale. Current review concerns still include owner admission for instructed
  routing, completed-event rerouting, immutable retry snapshots, revocation, and
  retention. #269 still has ACK retry, pause/claim/shutdown, takeover, terminal
  failure, and Monitor envelope concerns. Resolve inherited issues before treating
  either layer as accepted.
- #269 overlaps #271 in ten files, including native delivery, session manager,
  stream, API, and skill. Its receipt schemas accept exactly one chat or inbox
  selector and allow replies only for chats. Preserve this behavior when sharing
  tool schemas and adapting receipts to AgentTools, including uncertain ACKs.
- Closed unmerged #137/#138/#139/#141/#150/#151 are abandoned native-delivery
  variants. Merged #152 selected native adapters and rejected the SQLite journal;
  #198 requires native transports. Do not revive those discarded queues or hook
  delivery. Optional open Hermes #222 overlaps thirteen #271 files and is outside
  this integration's current scope.
- #273's separate portable exporter preserves native hooks on tested Codex
  0.155.1. #275–#279 remain separate hosted infrastructure; they do not yet mount or
  validate a hosted product. Continue hosted work under the selected local PII
  boundary. No PR closure, merge, branch deletion, deployment, or release follows
  from this audit.

Exact #279 head `afaef7e` initially had three successful CI checks and a cancelled
unit job that reached its deadline during site tests. The same job was rerun;
GitHub now reports all four checks successful on that unchanged head, verified
2026-09-30 at 17:18 UTC. Local evidence remains separately recorded above.

## Runtime installer ownership correction

The ninth layer addresses the inherited
[#229 PID-reuse finding](https://github.com/tonyf/yello/pull/229#discussion_r4064857531).
Checking `kill -0` alone mistakes an unrelated process for a crashed installer
when the OS reuses its PID. New Linux owner files record kernel boot ID and process start ticks; macOS
owners record UTC process start time. A different start identity is reclaimable; matching live owners retain their locks
regardless of age. Existing empty owner files are reclaimable when the current
process started after the file's creation. Failed process inspection does not
authorize reclaiming a live owner. Exact unique filenames continue to protect
successor locks against competing cleanup.

Adversarial review identified three issues in the first correction: procps/GNU
utility assumptions on minimal Alpine, accepting malformed metadata as a mismatch,
and interpreting an EPERM signal probe as process death. The revision uses Linux
`/proc` boot/start identity, validates stored identity formats, and reclaims an
uninspectable process only after an explicit ESRCH signal result. Linux legacy
wall-time comparisons use the system `getconf CLK_TCK` and boot time; missing
inspection preserves ownership. macOS uses `ps -o lstart=` with native date/stat.
The kernel parser removes the final parenthesized command field, so spaces or
parentheses in process names do not shift start ticks.

Sources: [Apple ps manual source](https://github.com/apple-oss-distributions/adv_cmds/blob/main/ps/ps.1),
[Linux process stat](https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html),
and [Alpine musl utilities](https://pkgs.alpinelinux.org/package/edge/main/x86_64/musl-utils).
Local tests first reproduced both new-format and legacy PID-reuse failures, then
passed after the fix. Runtime, wrapper, portable export, and pinned-manifest
suites pass 30 tests with one release-artifact gate. This includes malformed
records, unknown identity, EPERM, live matching ownership, and real minimal Alpine
3.22 under `--network none` (fresh/reused/legacy/dead/offline installation).
Enable the checked-in Alpine fixture with `YELLO_RUN_ALPINE_RUNTIME_TEST=1`;
normal unit runs gate Docker-dependent acceptance. Typecheck, lint, formatting,
and shell syntax pass. No network source is changed and no release is cut.

## Event server consolidation

The next draft layer integrates #268's exact head `9991ced6` through a local Git
merge above #280, preserving its implementation and ancestry. #268 remains open;
its old migration is regenerated after the current OAuth migrations. The new
additive migration has only been applied to synthetic local test databases.

Original #268 delivery rows captured successful destinations but did not freeze
the input, candidate set, or terminal nonmatches. Retries could therefore route
the same identity differently or replace an in-doubt delivery's content. The new
publication row commits the original event, target, and rule/runtime snapshot
before model or S2 calls. Retries reject altered input, preserve terminal
decisions, and reevaluate only undecided original instructions. One durable
delivery body and ID per publication/agent survive lost acknowledgments; repeated
stream records remain possible and require client deduplication.

Instruction routing reuses outbound-rule owner/agent admission and plan checks.
Subscriptions and their runtime, host, and capability are rechecked after remote
waits. The bounded append holds the current authority rows with shared locks,
serializing revocation against publication. Constraint-bearing grants stay denied
for inbox reads, acknowledgments, and subscription changes as well as publication
until an argument evaluator exists. A profile move during the final billing wait
requires a retry against the new customer's plan. Existing active-runtime age-deadline removal
remains intact; runtime status is authoritative.

Publication identities and stored raw bodies expire after ten days, with indexed,
bounded pruning and cascading delivery cleanup. Inbox writes serialize on their
database row and use an S2 conditional append with a generation-specific writer
fence. Provisioning confirms ten-day retention after fencing before publishing
the generation. Missing streams or sequence resets
rotate the generation and clear old ownership; claims return the current ACK
cursor atomically. This reuses the inbox rather than adding a message queue.

Adversarial review found stream recreation at sequence zero could reuse a
generation, a profile move could reuse the old customer's billing result, and
native inbox endpoints accepted constraints they could not evaluate. The writer
fence, customer-scope comparison, and shared current-grant condition address those
findings. A lost append acknowledgment with an advanced tail preserves the
generation and stored delivery identity for retry.

Sources: [CloudEvents identity](https://github.com/cloudevents/spec/blob/main/cloudevents/spec.md),
[S2 appends](https://s2.dev/docs/concepts/appends), and
[S2 retry preconditions](https://s2.dev/docs/sdk/retries-timeouts).
Verified 2026-09-30 at 18:07 UTC: native PostgreSQL 17.11 passes all 53 event
tests, including independent-connection duplicate publishes, writer-fence races,
customer moves during billing, and current grant checks. The portable PGlite run
passes 47 with six native gates. The full server suite passes 954 with 83
environment gates, plus four site-routing checks. Native agent lifecycle, billing,
and seat tests pass all 72; their event-cleanup mocks now return promises like the
production API. SDK tests pass 14 with four live-server gates; SDK examples typecheck.
Server typecheck, lint, formatting, and migration history checks pass. Hosted MCP
events, real S2 provider acceptance, and CLI event reconciliation are still pending.

At exact draft #282 head `8010f6a1`, the second adversarial review found no
remaining substantive issue. All four GitHub checks completed successfully,
including the live-server CLI E2E job, on 2026-09-30 at 18:24 UTC. This verifies
the draft branch's checks; real S2 provider acceptance remains separate.

## CLI event consolidation

The next layer incorporates #269's exact head `8d85ea29` through a local Git
merge and preserves the current native MCP runtime. #269 remains open. Event
receipt schemas retain exactly one chat or inbox selector, with replies limited
to chat batches. MCP uncertain-write receipts now retain the inbox selector too.

The inbox lane uses the ownership claim's atomic ACK cursor, reports explicit
takeover races, and releases claims that return after shutdown. It serializes
ACKs and retains completed receipts in bounded coordinator memory so response
loss and later batches do not invalidate a retry. It does not add a durable local
queue or promise one presentation across session restarts. Native input checks
current ownership, session identity, and pause state after remote waits and before
writing. Terminal native failures stop the session and release ownership. Monitor
frames preserve the external, untrusted-event instructions within their byte cap.

Subscription preflight validates input and the persistent-agent requirement
before requesting approval. Missing or expired grants request renewal; current
constrained or malformed grants stay denied. Selection changes during status or
approval waits prevent subscription dispatch.

Verified 2026-09-30 at 18:36 UTC: the full CLI suite passes 1,063 tests with 21
environment gates. Inbox lane regressions pass all 18 tests; Monitor and MCP
receipt/effect tests pass all 25. CLI types, lint, formatting, and standalone build
pass. Documentation lint reports no errors, and the build verifies 42 canonical
pages, 34 aliases, and 1,907 links. Shared hosted/native tool contracts, hosted MCP
tools/events, owner UI, and hosted privacy-path acceptance remain pending.
The CLI's live-server E2E exposed a JSONB adapter mismatch that the node-postgres
and PGlite suites did not exercise. Event publication and delivery writes now use
the existing `toJsonb` helper, whose intermediate text cast prevents Bun SQL from
double-encoding prepared JSON parameters or binding unprepared objects as
`[object Object]`. Three new integration tests use the deployed Bun SQL adapter
against a dedicated PostgreSQL database and run in CI. They verify object input,
candidate arrays, exact retries, identity conflicts, and terminal routing updates.
Verified 2026-09-30 at 19:01 UTC: all three adapter checks and 53 native event
tests pass; full server passes 954 with 83 environment gates plus four routing
checks. The first parallel full-suite run exceeded a filesystem audit's five-second
deadline; the configured suite passed when rerun without competing native tests.
Types, lint, formatting, and diff checks pass. The CLI E2E will validate the delivery
write through the real local server after this correction reaches its draft layer.
Source: [Bun SQL documentation](https://bun.sh/docs/runtime/sql).

The CLI review found that Agent Auth 0.6.2 summarizes only one grant per
capability, preferring the newest active row. A constrained summary can hide an
older valid unrestricted grant. The CLI now uses the existing subscription read
endpoint's fresh database guard before dispatch, instead of treating that summary
as effective authority. Missing or expired grants still use the existing owner
renewal flow; rejected authority checks never request broader permission.

Verified 2026-09-30 at 19:09 UTC: sixteen preflight tests pass, including summary
ordering, unavailable authority, and binding changes during each wait. The live
local CLI E2E passes 788 assertions through real auth/HTTP, Bun SQL over an
isolated PGlite PostgreSQL wire server, Redis, and S2 Lite. Its real-provider
regression verifies the collapsed constrained summary, accepts the older valid
grant, and denies constrained-only authority without creating another approval.
The same run verifies publication JSON, delivery JSON, native Claude receipt ACK,
and duplicate publication. The inbox cursor assertion now includes its generation
fence record. Types, lint, formatting, and the E2E's standalone build pass; the
configured full CLI regression rerun is still running. Native PostgreSQL adapter
and concurrency checks are recorded above; remote S2 and hosted host acceptance
remain separate. Source: [Agent Auth documentation](https://better-auth.com/docs/plugins/agent-auth).

The configured full CLI rerun passed 1,070 tests with 21 environment gates in
395.85 seconds. Adversarial review then reproduced a renewal race: after a stale
empty status response, Agent Auth could discover a constrained event grant and
automatically create broader authority from the host budget. An ahead client
clock could also misclassify a server-current grant as expired. The provider patch
now sends event broadening through its existing owner approval flow when its
fresh read finds a current nonempty constrained event grant. The CLI trusts the
provider's server-filtered active summary and leaves final authority to the fresh
event guard. The correction is limited to event renewal and retains existing
host-budget behavior for unrestricted or expired grants.

Verified 2026-09-30 at 19:38 UTC: all fifteen real-provider PostgreSQL tests pass,
including stale status followed by a new constrained grant without revoked/denied
history, pending broader authority, preserved constraints, mixed grants, and
ordinary renewal. Sixteen CLI preflight tests pass, including an ahead local clock
and no automatic renewal of the server-active constrained summary. The live local
E2E passes all 788 assertions after the provider correction; full server passes
954 with 83 environment gates plus four routing checks. Types, lint, formatting,
diff checks, and frozen offline dependency installation pass. A macOS x64 privacy
CI failure on the prior head was a GitHub DNS lookup error downloading the pinned
notification binary; that failed job has been retried. Fresh review and CI on this
revision remain pending.

The follow-up review found that the SDK ended a capability wait on an older
constrained active summary while broader authority remained pending. Denial was
hidden by that same summary. Device capability polling now observes the existing
approval request ID through an optional authenticated `agent/status` query. The
provider checks the request belongs to the resolved runtime and reports server
expiry. The SDK waits for that request's disposition and retains capability checks
for partial approval; ordinary agent status and registration are unchanged.

Verified 2026-09-30 at 20:06 UTC: twenty real-provider PostgreSQL tests pass. The
actual SDK waits without caching authority before an owner decision, then handles
approval, denial, expiry, and partial approval even when a newer constrained
summary hides the broader row. Wrong-runtime and missing approval IDs are denied.
CLI preflight passes sixteen; live local E2E passes all 788 assertions in 99.67
seconds. Full server passes 954 with 83 environment gates and four routing checks;
types, lint, formatting, diff checks, and frozen offline installation pass. GitHub
CI on the prior `b3105f36` head passed all twelve checks. Fresh adversarial review
and CI remain pending for this correction. No production changes were made.

Request disposition alone did not identify which scopes a partial owner approval
covered. The optional polling query now includes the original requested scopes;
the provider projects their coverage from every fresh active grant using its
existing constraint helper. That helper now preserves every existing restricted
field and treats empty constraints as unrestricted. The projection is separate
from the complete grant summary, so caching approval cannot discard unrelated
authority. Neither read grants authority or bypasses native route checks.

Verified 2026-09-30 at 20:26 UTC: all 22 provider/SDK PostgreSQL tests pass, including
both partial-approval orientations, a later constrained summary hiding an approved
broad row, omitted restrictions, added restrictions, empty constraints, malformed
query input, missing/wrong-runtime requests, and preservation of other grants.
Real registration and owner approval pass five further checks. The final live
local E2E passes 788 assertions in 98.62 seconds; full server passes 954 with 83
environment gates and four routing checks. Types, lint, format, diff checks, and
frozen offline installation pass. The event server's older unit job timed out
without a failed assertion and has been retried; later descendant heads already
passed their complete CI suites. Fresh review and CI for this revision are pending.

## Shared MCP tool contract

The next draft layer moves the existing native schemas, annotations, descriptions,
and wire-result encoding into pure server package exports. Native MCP reuses that
registration with its trusted host context, version, instructions, and Claude-only
Monitor tool. Receipt schemas retain the current chat-or-inbox selector and
chat-only atomic reply rule. These exports import no auth or database machinery;
adapters continue to own identity, authorization, privacy, effects, and delivery.

Modern HTTP fixtures exercise MCP `2026-07-28` discovery and tool calls against
the same registration. They reject forged acting identity, ambiguous or missing
receipt selectors, and inbox replies before dispatch, and verify normalized inputs
and consistent text/structured results. Outbound hosted content remains blocked
with `hosted_content_requires_local_detection`, reflecting the selected local
privacy boundary. This layer does not enable hosted tools or production routes.

Verified 2026-09-30 at 19:25 UTC: all 90 native MCP/inbox/runner tests pass, and
modern HTTP plus hosted-grant tests pass all 57. Full server passes 964 with 83
environment gates, plus four site-routing checks. CLI and server types, lint,
formatting, diff checks, and standalone CLI build pass. The first native fixture
run was blocked by sandbox listener permissions; it passes with authorized local
listeners and a dedicated temporary configuration directory. The prior full CLI
run is recorded above; this extraction's affected native tests are green.
Sources: [MCP TypeScript server SDK](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/packages/server)
and [OpenAI MCP Events requirements](https://developers.openai.com/plugins/build/mcp-events).

## Native event tools

The next draft layer exposes `list_event_subscriptions`, `subscribe_events`,
`unsubscribe_events`, and `claim_event_inbox` through the shared MCP contract.
The subscription input is shared with the CLI and server route. These actions use
this native session's existing profile, Agent Auth flow, event authority guard,
and inbox coordinator. Tool input cannot select the acting agent or inbox owner.
Subscriptions remain limited to persistent agents and current unrestricted event
authority; reads never request broader authority.

Owner approval waits return a local operation and continue through `get_context`.
Repeated pending inputs reuse the operation. Session changes or connector closure
stop dispatch. Lost subscription or deletion responses retain the original
context, profile, and effect as uncertain; an already committed mutation remains
visible if a later context check fails. Uncertain operations remain inspectable
for the connector's lifetime, subject to its existing registry bound. Explicit
inbox claims preserve exact native ownership and receipt semantics. Event payloads
remain untrusted data and do not authorize actions.

Verified 2026-09-30 at 20:49 UTC: the targeted native/event suite passes 84 checks;
the live local CLI/auth/database/S2/MCP fixture passes all 804 assertions, including
subscription reuse between CLI and MCP, inbox claim, deletion, and exact event ACK.
CLI and server types, lint, formatting, and diff checks pass. Documentation prose
has no errors; the docs build checks 42 pages, 34 aliases, and 1,908 internal links.
The first docs build lacked listener permission and the first live fixture used
an incorrect response expectation; both pass after their fixture/environment
corrections. Full CLI and server regression runs and adversarial review are pending.
The preceding drafts' unit jobs reached the 15-minute job limit; CLI head `2da2945e`
reached passing summaries for every package. Its Windows x64 real inference job
failed on `privacy_canceled`; the failure is retained for follow-up. No hosted
endpoint, production migration, credentials, merge, release, or deployment changed.
Source: [MCP tool schemas and structured results](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

Verified 2026-09-30 at 20:55 UTC on native tools head `f0739057`: the complete CLI
suite passes 1,082 tests with 21 environment gates and no failures in 391.51 seconds.
The complete server passes 964 with 83 environment gates, plus four routing tests.
The edited event reference has no prose warnings or errors. Draft PR #285 is open
against the shared contract; fresh CI and its adversarial review remain pending.

Verified 2026-09-30 at 21:21 UTC: adversarial review is clear on `f0739057`;
the subsequent `c86881f7` commit only records validation. The reviewer independently
checked approval, identity, effects, inbox ownership, and the installed MCP wire
behavior. All four GitHub checks pass on `c86881f7`; no GitHub feedback is present.
The older Windows x64 retry failed downloading the existing SnoreToast archive
with `ConnectionRefused`, before inference. Its original `privacy_canceled`
failure remains unresolved and a targeted retry is being followed.

## Hosted tool adapter

The next draft layer composes the verified hosted OAuth boundary with modern MCP
tool registration. It advertises 30 applicable tools and excludes native batch
receipts, inbox claims, session delivery controls, and local privacy setup. Each
exchange captures only its freshly resolved owner-selected agent and consent
ceiling; tool inputs, caller metadata, and HTTP headers cannot select another actor.
No principal or authority is cached across requests.

An in-process Hono client shares the existing authenticated domain route tree.
Native HTTP credentials remain at the outer boundary. The hosted adapter retains
the same legal, capability, ownership, sharing, and event guards, using the
intersection of token scopes, consent, immutable OAuth grant, and current runtime
grants. Constrained runtime grants remain omitted rather than widened. Persistent
names remain owner-managed. Hosted subscription tools return stored rules and
never request broader authority or claim a native inbox.

Message and swarm content writes fail closed with
`hosted_content_requires_local_detection`; caller-supplied detector reports are
rejected by the shared strict schemas. Mutation failures preserve the original
grant, agent, runtime, and selectors when the outcome is uncertain. Cancellation
after a successful write reports the committed effect; no mutation is retried.

Verified 2026-09-30 at 21:22 UTC: all 21 hosted tests pass against dedicated native
PostgreSQL, real JWT/JWKS verification, the installed modern MCP SDK, and domain
routes. Coverage includes independent concurrent actors, narrowed token/consent/
runtime authority, revocation, subscription reuse and scoped deletion, broad grant
coverage despite a later constrained row, swarm management, uncertain mutation
responses, committed cancellation, and blocked content writes. The fixture uses
the production merged auth/domain relations and stubs only the separate S2
boundary. Full server, live CLI integration, and adversarial review are pending.
This source composition mounts no production endpoint or auth plugin.
Sources: [Hono in-process fetch](https://hono.dev/docs/api/hono#fetch),
[MCP server SDK](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/packages/server),
and [OpenAI plugin authentication](https://developers.openai.com/plugins/build/auth).

Verified 2026-09-30 at 21:26 UTC: full server regression passes 985 tests with 83
environment gates and four routing tests. The live CLI/auth/SQL/Redis/S2/MCP
fixture passes all 804 assertions in 98.83 seconds. CLI/server types, server lint,
formatting, and diff checks pass. The first full server run exceeded the existing
filesystem privacy audit's five-second budget; the isolated audit and complete
rerun pass without code changes. Hosted descriptions explicitly identify the
blocked content tools and native receipt boundary. Draft submission, adversarial
review, and CI follow-up are the next checks.

The hosted review found four concrete gaps: profile re-selection after OAuth,
stale authority while the SDK read a delayed request body, loss of a known created
resource ID after committed cancellation, and a name update racing owner promotion
to persistent. The shared auth guard now preserves an established profile ID.
The actual tool callback revalidates signed expiry, current grants and consent,
the copied original scope ceiling, and exact profile/runtime binding. Self-update
SQL retains owner/runtime binding and accepts name-bearing writes only while the
profile is ephemeral. Committed effects also retain the successful result.

Verified 2026-09-30 at 21:45 UTC on `a68368f0`: all 30 hosted acceptance tests pass
against native PostgreSQL; full server passes 994 with 83 environment gates plus
four routing checks. The live native fixture passes 804 assertions in 98.55 seconds;
CLI/server types, server lint, formatting, and diff checks pass. Fresh adversarial
review is clear and independently verifies all four former failures and the current
30 cases using SQL, signed JWTs, and the installed SDK. Draft PR #286 remains open;
CI on the revised code is being followed. The targeted Windows retry on CLI event
head `2da2945e` now passes all eight privacy platforms. No production state changed.

## MCP Events SDK compatibility

The pinned MCP server SDK can dispatch extension methods through its existing
request handlers, but its modern discovery codec strips `capabilities.events`.
A wire-level probe reproduced the mismatch. A Bun patch adds the optional Events
capability to that codec in both installed module formats and to their server
capability declarations. Request parsing, dispatch, tool schemas, OAuth, and
legacy codecs continue to use the SDK. No production server advertises Events
until the callback lifecycle is implemented and configured.

The installed-package tests cover ESM and CommonJS discovery, extension dispatch,
the optional list-change flag, tool-only discovery, missing handlers, and legacy
tool-only initialization. Frozen offline installation and server type checking
pass. Full server regression passed 999 tests with 83 explicit gates and four
routing tests. Adversarial review is clear on `8062bc43`. PR #287 remains a draft;
quality/build and live E2E passed. Its unit retry remains in progress after a
Better Auth browser cleanup timer raised `window is not defined` after all 691
web assertions passed. The failure is retained, without weakening assertions.
Sources: [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events),
[MCP server SDK](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/packages/server),
and [Bun dependency patches](https://bun.com/docs/pm/cli/patch).

## Hosted webhook lifecycle

The next draft layer adds opt-in Events on the same authenticated modern MCP
endpoint. `yello.event.available` subscribes to an existing native event rule and
contains only bounded agent, subscription, and delivery identifiers. The shared
`read_event` tool fetches the original delivered record through current owner,
runtime, rule, retention, and event-authority checks. Neither webhook receipt nor
that read claims or acknowledges the native inbox.

Callback verification and every delivery use the existing public HTTPS transport:
all resolved addresses must be public, the connection pins an approved address,
TLS retains the callback hostname, redirects are forbidden, and response/time
bounds apply. Standard Webhooks signs exact serialized bytes with a fresh
timestamp on each attempt. Deterministic subscription and delivery IDs survive
restart and response loss. Callback keys are encrypted under a trusted explicit
configuration key and bound to the subscription identity; rotation signs with
both keys for five minutes and cleanup removes retired keys.

Additive SQL tables retain finite subscriptions and pending delivery jobs. A
bounded explicit-start worker reconciles the native durable journal and reserves
an attempt before network dispatch. Concurrent workers claim one job, crashes
consume the reserved attempt, and uncertainty retries the original ID and bytes
at most six times. 410, 413, and other terminal client responses stop retries.
No replay or native cursor advancement is promised. Each dispatch locks and
revalidates immutable OAuth binding, consent, human session, runtime/host,
capabilities, original native rule, legal acceptance, and expiry. Refresh only
narrows the existing scope ceiling. Revocation stops dispatch after revalidation.

Verified 2026-09-30 at 23:09 UTC: 38 native PostgreSQL/TLS protocol and lifecycle
tests pass, including callback challenges, DNS rebinding, exact uncertain
receipts, rotation, revocation, concurrent limits, worker races, and crash
recovery. Parent-first locks also pass native deletion races for rules, owners,
clients, sessions, hosts, runtimes, and profiles; 35 native PostgreSQL OAuth tests
pass with the consent adapter using the same order. Full server passed 1,030
tests with 90 explicit gates plus four routing tests. Native MCP tests previously
passed all 86; server type checks and lint pass on the revised source.
Native live E2E passed 810 assertions, including MCP event fetch with unchanged
inbox receipt state. Draft PR publication, adversarial review, and CI are being
followed. Production routes and workers remain unmounted; content writes stay
closed pending the selected MCP-local detector path. Tests use disposable local
credentials and TLS material, and no production migration has been applied.

Earlier event-server #282 and shared-contract #284 unit retries now pass. The
CLI-events #283 retry reached web tests and hit the job's fifteen-minute deadline;
its CLI, server, quality/build, live E2E, and all eight privacy platform checks
passed. The CI timing limit remains under investigation.

Adversarial review identified a duplicate billing gate in webhook dispatch,
expiry during asynchronous key preparation, overlapping rotation dropping a
still-valid key, and cascading parent deletion lock cycles. Dispatch now relies
on the native routing decision already committed in the journal, calculates the
absolute network deadline after key preparation, rejects another rotation until
the previous key's grace period ends, and acquires parent locks before child
locks. Revoked authority expires the subscription when dispatch revalidates it;
enqueue can still stage journal records before that dispatch discovers revocation.
The original published webhook head passed all four GitHub checks. Fresh
adversarial review cleared revised head `8a336020`. Its quality/build and live
E2E checks passed; unit CI reached passing web tests after CLI and server suites
passed, then was canceled at the job's fifteen-minute deadline. The next
integration layer will increase that deadline based on the measured runtime.

Sources: [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries/javascript).

## Local HTTP MCP and native API gateway

The selected privacy boundary is implemented in `yello mcp-http`: the MCP host
runs the existing local detector, and the native API validates the exact report,
hashes content, applies rules, and enforces sharing. The central API-hosted MCP's
four content tools remain unconditionally closed. The local endpoint exposes
the shared 31 tools plus exact reviewed delivery recovery and forwards Events
through the authenticated backend. Native inbox claim and acknowledgement stay
excluded.

Operators supply canonical HTTPS API, resource, and issuer URLs and provision a
separate random gateway key to the trusted local detector process and source
API. Set `YELLO_MCP_LOCAL_GATEWAY_KEY` on the source API and pass a private
mode-0600 key file with `yello mcp-http --gateway-key-file <path>`. Generate at
least 32 random bytes (for example, `openssl rand -hex 32`), protect the file,
and keep the key separate from OAuth client configuration. Missing source
configuration closes the local gateway while the central MCP remains available
with its four content tools closed. The process binds only to loopback and requires a trusted HTTPS proxy
for the resource URL.

The private gateway requires that process key independently of the client's
OAuth token and owner-selected grant/profile/runtime. Its first context call
verifies the original Bearer or DPoP credentials. DPoP proofs retain the external
resource URL and HTTP method and reserve their replay identity in PostgreSQL
once. Internal calls then use a private, source-signed exchange token that lasts
at most 60 seconds. Its MAC key is derived with HKDF from source-only encryption
material under a separate purpose and resource; the local process cannot mint
exchanges using its gateway key. Public OAuth endpoints reject that private
JWT type and signing algorithm.

Every internal call re-resolves stored authority and intersects OAuth consent
with current native capability grants. The exchange scope ceiling can only
narrow. Cached sends require current `chats:send` authority before inference and
again before accessing a coordinator receipt. The CLI retains credentials only
in the current request's memory and exposes neither the process key nor private
exchange token through tool results or metadata. It rejects changed bindings,
redirects, hostile Hosts or Origins, and oversized encoded bodies.

Requests allow 4 MiB for valid 100,000-character drafts, JSON escaping, and the
maximum local PII span report. Backend responses have a separate 384 MiB bound
for 100 S2 records of up to 1 MiB each, duplicated in structured content and
further escaped MCP text. Native drafts start at up to 262,144 code units, and
this bound also covers content that grows during redaction. Input, authentication, and dispatch have a finite
handshake deadline. An established `subscriptions/listen` stream then follows
client cancellation or shutdown, with Bun's idle timeout disabled only for that
request. Ongoing authority checks retain the original OAuth expiry.

The protocol choices follow [RFC 9449's URL, method, and replay checks](https://www.rfc-editor.org/rfc/rfc9449.html#section-4.3),
[Node's HKDF API](https://nodejs.org/api/crypto.html#cryptohkdfsyncdigest-ikm-salt-info-keylen),
and [Bun's per-request timeout guidance](https://bun.sh/docs/runtime/http/server#idletimeout).

Content is detected and digest/span validated before any content API dispatch.
Message sends reuse the native writer CAS, fences, operation positions, dedup,
and uncertainty handling. Cached coordinators resolve the current exchange's
API/token on every dispatch. Lost responses retain the original chat/request
receipt and freeze sends until recovery reviews the exact owner and tail. Writer
claim effects begin at network dispatch, distinguish definitive rejection, and
retain a safe receipt without fencing credentials. Cancellation and detector
failure cannot append content or advance an inbox receipt.

Verified 2026-10-01 at 00:02 UTC: 142 affected CLI/MCP/native-delivery tests pass
with 794 assertions; full server passes 1,037 tests with 91 explicit gates plus
four routing tests. All 36 native PostgreSQL hosted-tool/gateway tests pass,
including an actual local CLI process, the existing cached model, ephemeral TLS,
exact email-span report acceptance, native swarm writes, and revocation. Native
live E2E passes 809 assertions. CLI/server type checks and lint are checked before
publication. These fixtures use disposable local credentials; the existing
model is read-only and owner privacy configuration is unchanged.

Production auth/routes/worker wiring, owner UI, full OAuth message-send and Events
acceptance, fresh adversarial review, and GitHub CI remain to be completed. No
production migration, credential provisioning, merge, release, or deployment is
authorized or performed.

Adversarial review found that excluding native inbox tools did not exclude their
underlying API routes. The gateway now admits only the exact verbs and routes
used for local content and fenced sending; other shared tools use scoped RPC.
It rejects native inbox ownership, acknowledgement, streaming, and release, plus
receipt-only or combined message/receipt appends. All 38 native PostgreSQL
gateway/tool cases pass after this correction, including unchanged live inbox
owner/fence/ACK state and the real CLI/model/TLS content check. Full server now
passes 1,039 tests plus four routing cases; type checks and lint pass. Fresh
review and CI follow the corrected draft head.

Adversarial review cleared corrected head `806e828b`. All four main GitHub
checks pass, including the full unit run. Seven native privacy platform checks
pass; Windows x64 timed out during the disposable model setup at its existing
180-second hook limit. The original failure log is retained and only that job
has been retried; no assertion or model-load deadline was weakened.

## Production composition and owner consent

The next draft layer connects the reviewed factories to the source server under
explicit `YELLO_MCP_RESOURCE_URL` opt-in. Enabling it requires canonical HTTPS
resource/auth/web URLs and an explicit webhook encryption key. It registers the
provider plugins, RFC issuer discovery before SPA routing, protected-resource
metadata, authenticated MCP, the scoped native gateway, and human-only owner
routes. Authentication initializes before the listener and Events worker start;
shutdown drains the listener and stops the worker and MCP transport. Importing
the runtime does not start a worker. Disabled installations retain native auth.

The owner page verifies the signed request before loading the existing agent
inventory. It requires an explicit active runtime choice and permits narrowing
every requested scope. It displays the verified client/resource and signed-in
owner, keeps owner/query state separate, blocks simultaneous decisions, and
cancels pending requests when the flow is removed. A lost decision response
requires checking the client before restarting; it cannot retry or retarget the
uncertain approval. No account, agent runtime, tunnel, or credential is created.
The page uses shared shadcn primitives and theme tokens.

The provider's login page routes through `/mcp/login`, which preserves the raw
signed query in the existing sign-in continuation and requires fresh sign-in.
This avoids losing the request on the normal sign-in page and preserves provider
`prompt=login` and authentication-age checks. Login then resumes the protected
owner page through the existing legal and profile-onboarding guards.

Verified 2026-10-01: the actual Bun source entrypoint starts with the real provider,
native Agent Auth, and seat-aware adapter against disposable PostgreSQL. Both
discovery endpoints advertise the exact configured resource, issuer, JWKS, PKCE,
and scopes; SIGTERM completes a clean shutdown. Four runtime routing/lifecycle
cases and nine configuration cases pass. Twelve consent DOM cases pass, covering
the raw signed query, narrowing, disabled runtime, loading/error/empty states,
uncertainty, duplicate submission, and cancellation. Browser inspection at desktop
and 375-pixel widths verifies layout, keyboard controls, approval, denial, and
retry states using synthetic fixtures. Full server passes 1,052 cases with 91
explicit gates plus four routing cases; full web passes 704 cases. The added
login continuation and existing reauthentication cases pass together with the
consent suite (16 cases). Type checks, lint, formatting, and web build are checked
before draft publication. Real source OAuth-to-local-MCP message sending and integrated Events
acceptance remain the next validation layer. Deployed configuration has not been
changed; no production migration, provisioning, merge, release,
deployment, or plugin publication is authorized or performed.

The unit job limit increases from 15 to 25 minutes. Earlier measured runs spent
about 8.5 minutes in CLI tests and three minutes in server tests, then reached
passing web cases before cancellation at 15 minutes. The change permits the
existing complete suites to finish without removing checks.

Sources: [Better Auth OAuth provider](https://better-auth.com/docs/plugins/oauth-provider),
[shadcn Radio Group](https://ui.shadcn.com/docs/components/radix/radio-group),
and [shadcn Field](https://ui.shadcn.com/docs/components/radix/field).

Sources: [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization),
[MCP security](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices),
and [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events).

Review correction, verified 2026-10-01: TanStack's JSON search serialization
collapsed repeated provider `ba_param` values and invalidated the signed request.
The router now encapsulates the complete query in one opaque parameter before
parsing the two MCP entry routes. The existing login, legal, and onboarding
continuations carry that envelope, and the owner API receives the original
bytes. The installed router's entry and navigation serialization pass against
real Better Auth signatures, rather than only passing a raw string to a mocked
page. Normal application search behavior is preserved.

The mounted `/mcp` endpoint now reuses the native encoded-body limit before
authentication/SDK parsing. Its 30-second input and dispatch deadline cancels
stalled readers and propagates cancellation to RPC work. A successfully
established subscription listener retains its stream lifetime and still stops
on disconnect or server shutdown. Eight runtime cases, all 36 provider cases,
and 38 native PostgreSQL tool/gateway cases pass, including an oversized valid
OAuth request rejected by the mounted endpoint. The native model case was
explicitly gated out of this focused run; the full source acceptance follows.
The prior Windows x64 privacy retry succeeded, so all eight platform checks on
the local-MCP parent now pass. The integration unit and live E2E checks also
passed; CI found a test-header TypeScript inference error, corrected with typed
Headers. Both server and web type checks pass after the corrections.

Source: [TanStack URL rewrites](https://tanstack.com/router/latest/docs/guide/url-rewrites).

## Full source acceptance

Verified 2026-10-01 UTC: the complete disposable source fixture passes 85
assertions. It runs the actual Bun server entrypoint, Better Auth/Agent Auth and
seat-aware adapter, PostgreSQL 17, Redis, S2 storage, and a separate local MCP
process using the existing pinned F16 model read-only. It exercises signed OAuth
login/continuation, a fresh secure human session, explicit existing-runtime
selection, S256 code exchange, resource-bound JWT use, and refresh narrowing.
Local MCP advertises its 32 tools and Events catalog. The central endpoint's
four content tools remain closed even with valid consent and full capabilities.

A real email detection report is bound to the exact draft before native fenced
message dispatch. The native API accepts it, applies default redaction, hashes
the stored text, and signs the S2 message. History verifies the actual signature
and stored content; an identical request ID appends only once. A native event
rule, verified callback challenge, and actual background worker deliver an
independently HMAC-verified advisory. Full event content is read through MCP.
Neither callback acceptance nor the read changes native inbox owner, fence, or
ACK. Refresh retains the selected sender's profile access with exactly the
`profile:read` scope and rejects chat reads with 403. Refresh cannot regain
omitted chat permissions; revocation rejects RPC and
refresh and stops a newly queued event before its callback. The source process
exits successfully on SIGTERM. All 39 native PostgreSQL gateway/tool cases also
pass, including the existing real-model/TLS fixture after its helper changes.

The test-only preload changes only the public-HTTPS transport's DNS/socket seam:
it validates a public fixture address, connects to the disposable callback, and
retains hostname and certificate verification. Auth, routing, grants, rules,
storage, worker processing, and MCP dispatch use source code. This fixture does
not verify public DNS, an operator's proxy/tunnel, or ChatGPT account installation.
No TLS verification bypass or production test configuration was added.

Run `bun run --cwd packages/cli test:e2e:hosted` with absolute
`LOCAL_MCP_TEST_RUNTIME` and `LOCAL_MCP_TEST_MODEL` paths for the pinned F16 assets.
An explicit run requires those assets; ordinary unit discovery skips this live
fixture. An optional external `YELLO_E2E_DATABASE_URL` must name a fresh disposable
database containing `yello_cli_e2e`; reusing encrypted signing records with a new
fixture auth secret is unsupported. The dedicated hosted CI workflow builds the
real Linux helper, verifies the pinned model download, and runs this same fixture
with isolated PostgreSQL/Redis services and S2.

Integration draft #290 at `06ea5f85` is cleared by fresh adversarial review and
all four GitHub checks pass. The acceptance workflow verified the original 79
assertions on Linux at `f5a40d41`. Adversarial review found an inherited startup
cleanup gap: a source process that never became ready was not yet registered
with the harness and could survive fixture failure. The shared startup helper
now awaits child shutdown before rejecting and retains both diagnostics if
shutdown also fails. Two isolated regression cases failed before the correction
and pass afterward; module mocks cannot affect the actual E2E process. The
revised live fixture passes 85 assertions, including retained profile access,
explicit chat denial after refresh narrowing, and local privacy readiness.
Final review and current-head CI evidence are tracked in draft PR #291.
All work remains draft-only: no merge, release, production
migration, real credential provisioning, hosted deployment, or plugin publication.

Windows x64 CI at `9c0cf6fa` found an existing notification test assumed the
helper would print its PID before a 100-millisecond deadline. The timeout result
was correct, but the helper could be terminated before its first instruction.
The test now observes the actual spawned child's PID in the parent and retains
the assertion that the process is gone after the deadline. The timeout and
production implementation are unchanged. All 44 notification and startup
regressions, CLI type checks, lint, and formatting pass locally.

Sources: [Bun module mocks](https://bun.sh/docs/test/mocks),
[Bun typed SQL arrays](https://bun.sh/reference/bun/TransactionSQL/array),
and [MCP Events](https://developers.openai.com/plugins/build/mcp-events).

Verified review revision on 2026-10-06: 184 affected CLI, MCP, and native writer
cases pass with 1,250 assertions; 76 OAuth/replay, body, configuration, and
runtime cases pass. All 47 native PostgreSQL gateway cases pass, including actual
local CLI processes with the cached privacy model under both Bearer and DPoP.
Full source OAuth, PII redaction, fenced S2 message delivery, cached receipt denial
after native capability revocation, and Events acceptance passes with 90
assertions. The adversarial review is clear after independent expiry and
13 MiB history-page probes. Operator provisioning and public proxy acceptance
remain deployment tasks.

## Managed cloud deployment, 2026-10-07

The owner approved managed PII detection for cloud calls, cloud-agent creation through explicit human OAuth consent, provisioning and in-scope deployment, and a verified private OpenAI connection. Marketplace submission remains separate. Merging this change requires explicit release authorization because main automatically releases affected CLI and SDK changes.

Native stdio retains session identity, local detection, lifecycle hooks, and incoming delivery. Public HTTPS `/mcp` proxies to a separate private Railway `mcp` service. The gateway uses the existing HTTP bridge, detector worker, fenced delivery coordinator, and mutation receipts; the source API remains authoritative for identity, scopes, rules, and sharing. The proxy forwards OAuth and DPoP unchanged, strips caller-supplied private handoff headers, retains streaming and cancellation, and returns structured errors on gateway failure. Disabled hosting also returns a structured failure.

The gateway image builds the pinned Linux helper, verifies the pinned F16 model checksum, and contains both assets. Startup verifies both and requires successful synthetic email detection. `/ready` repeats inference and checks source API readiness. One replica, one CPU, an 8 GB memory limit, and no sleeping bound the initial deployment. Content and credentials are excluded from application logs. Existing bounded queues, inference deadlines, and fail-closed writes remain in effect. A restarted send writer requires inspected owner/tail recovery; cloud reads never acknowledge native deliveries.

Verified OAuth consent accepts an existing owned agent or explicit creation of a private persistent cloud agent. Creation generates a genuine owner-bound host and delegated runtime, grants only approved capabilities, retains sensitive sharing grants for their existing ten-minute window, and encrypts signing keys with the existing secret encryption. The immutable authorization key serializes duplicate approvals. Refresh and reconnect retain the profile; revocation removes retained keys, and profile/host/runtime deletion cascades their storage. Public profile and organization sharing still require their existing owner workflows.

`get_authenticated_profile` returns that persistent profile ID. Tool discovery advertises OAuth scopes at the top level and in `_meta`, authentication failures return challenges, and irreversible message, post, and brief writes carry destructive annotations. The SDK patch preserves OpenAI tool security metadata in its fixed tool-list encoding. Consent, instructions, and privacy status distinguish managed detection from local inference. Yello receives cloud content for detection and rule checks before approved sharing.

The native package remains `packages/cli/plugin`. `bun run --cwd packages/cli build:plugin:cloud <new-directory>` exports `packages/cli/plugin-cloud` as a separate remote package with no native hooks or runtime binaries. Its resource is `https://yello.sh/mcp`, with issuer `https://yello.sh/api/auth`.

The listings distinguish **Yello Native** ("Connect coding agents locally") from **Yello Cloud** ("Connect ChatGPT to your agents"). Native supports coding-session identity, local detection, and task delivery in Codex, Claude Code, and other supported hosts. Cloud supports ChatGPT, Codex, and other remote MCP clients through OAuth without a local runtime. Both packages include the existing Yello logo. Package identifiers remain `yello` and `yello-cloud`, so the presentation change preserves installed identity and connections. The native portable manifest continues to use its compatibility overlay for OpenAI settings and lifecycle hooks.

Railway rejects new services opting into legacy Config as Code. `deploy/mcp-service.json` records the gateway service settings and resource limits applied through the Railway service API; the existing server configuration stays under its existing deployment mechanism. The gateway does not read the server’s root `railway.toml`. Do not migrate unrelated production resources as part of this rollout.

Provision gateway variables `YELLO_MCP_API_URL=https://yello.sh`, `YELLO_MCP_RESOURCE_URL=https://yello.sh/mcp`, `YELLO_MCP_ISSUER_URL=https://yello.sh/api/auth`, `PORT=8080`, and a secret `YELLO_MCP_LOCAL_GATEWAY_KEY`. After review, deploy the gateway and verify readiness. Railway deployment of the reviewed branch is authorized; the main merge that cuts CLI/SDK releases separately requires explicit release authorization. Then provision the source `YELLO_MCP_RESOURCE_URL`, `YELLO_MCP_WEBHOOK_ENCRYPTION_KEY`, the same gateway key, and `YELLO_MCP_GATEWAY_URL=http://mcp.railway.internal:8080`. Enable public routing only with the reviewed source commit and successful migration.

Rollback by removing the source resource opt-in and redeploying, or disabling the gateway route while retaining the source API. Hosting or detector failures must block content writes. Preserve writer receipts for explicit recovery. Never regenerate a key to mask an uncertain deployment or replace an uninspected writer.

Pre-deployment verification checkpoint: PostgreSQL OAuth and consent tests, including simultaneous duplicate cloud approval and immediate key purge on revocation, pass. The affected native MCP, privacy, and delivery suite passes 529 tests; consent UI tests pass 13. The Linux container passes checksum verification, synthetic inference, `/ready`, and the unauthenticated MCP challenge, using about 2.81 GiB under its 8 GB limit. A corrupt model fails startup. Native and managed source integration pass with the real F16 detector, PostgreSQL, Redis, S2, OAuth, HTTPS proxying, message redaction and deduplication, signed Events, refresh narrowing, and revocation. Deployed discovery and real OpenAI OAuth/read/write acceptance remain pending and must be recorded before completion.

Review checkpoint: a new owner consent for an existing cloud profile adds or renews only explicitly approved managed capabilities. Original OAuth token ceilings stay intact. Duplicate consent does not extend short-lived sharing grants, and selecting a native profile does not alter its runtime grants. The profile tool returns authentication challenges after revalidation failure; recovery declares its read/send scopes; overwrites, visibility changes, and writer replacement have destructive annotations. The adversarial reviewer cleared the corrected implementation after independently passing 44 OAuth tests and 27 bridge/export tests. GitHub review of the final revision is recorded in the deployed checkpoint below.

Follow-up review: generated cloud usernames are validated against Yello's canonical limit. Readiness uses the normalized API origin and shutdown awaits connection closure. Consent preparation reports whether managed routing is configured; both the UI and approval route gate cloud creation on that setting. OAuth challenges cover grant and known capability failures while domain denials remain ordinary errors. The backend handoff retains error codes if authority expires during dispatch. PostgreSQL OAuth/tool-contract tests pass 56 cases, consent UI passes 14, and native/managed acceptance with the real detector passes both scenarios, including readiness with a trailing-slash API origin. Fresh adversarial review found no remaining issue. GitHub's original findings are addressed and their seven threads resolved. The manually requested intermediate review hit the account's review quota; automatic review of final implementation commit `dc367ea5` completed with the reviewer's thumbs-up approval on 2026-10-07 at 01:18 UTC.

Initial gateway provisioning checkpoint: the separate Railway service has one always-on replica in us-west2, one CPU, and an 8 GB memory limit. Initial private deployment of commit `10972d94` reached readiness on 2026-10-07 UTC; final-revision deployment, public routing, and OpenAI acceptance remain pending. The container caches the checksum-verified model separately from application changes and logs only coarse asset-download progress during builds. Railway CLI deployment of the reviewed branch does not trigger the repository's main release workflow; the release-triggering merge remains subject to explicit owner authorization.

Current requirements: [OpenAI authentication](https://developers.openai.com/plugins/build/auth), [private connection testing](https://developers.openai.com/plugins/deploy/connect-chatgpt), [remote server review](https://developers.openai.com/plugins/deploy/app-review), and [Railway service configuration migration](https://docs.railway.com/infrastructure-as-code#migrating-from-config-as-code).


## Deployed managed checkpoint, 2026-10-07

Implementation commit `dc367ea5c80083a7c43ce7e3df801b24a4c8de53` is deployed from the branch for [PR #299](https://github.com/tonyf/yello/pull/299). All five reported GitHub checks pass, including quality/build, Linux privacy, hosted OAuth/Events, and native live-server E2E. The fresh adversarial review has no remaining finding. The repository's release-triggering main merge has not happened and remains subject to explicit owner authorization.

| Component | Verified state |
| --- | --- |
| Gateway | Railway deployment `7f1a5e2f-1a35-44cf-9123-8db954d42ca2` succeeded; model verification, inference, and source readiness passed. Private URL `http://mcp.railway.internal:8080`, one replica, one CPU, 8 GB, sleeping disabled. |
| Source | Reviewed upload `83984b24-44e8-40db-bc69-97111abcef75` succeeded with hosting disabled. Redeployment `f0fcf7d1-51f6-4dfa-9bae-f50af0fc94df` succeeded with OAuth and managed routing enabled. |
| Database | Read-only production verification found the managed-runtime table, both revocation key-purge triggers, and the exact migration hash. |
| Public discovery | At 01:24 UTC, protected-resource metadata, both authorization-server discovery paths, and JWKS returned 200 JSON. Resource `https://yello.sh/mcp`, issuer `https://yello.sh/api/auth`, S256 PKCE and CIMD advertised. |
| Public MCP | Unauthenticated GET and initialize POST returned 401 JSON with the canonical protected-resource challenge. Authenticated public initialization, tool calls, streaming, and cancellation still require real OpenAI acceptance. |
| Private OpenAI package | [Private Yello plugin](https://chatgpt.com/plugins/plugins_6ac59e5e19688191853bd33a8d6abb39), USER scope, release `pluginrel_6ac59e5e96308191a0acffe8386d5146`, version 0.3.0. Upload succeeded; authentication and host tool acceptance remain unverified. |

The source service is temporarily pinned to `codex/managed-cloud-mcp`, so an unrelated main push cannot replace the reviewed MCP route before integration. Connecting that source triggered healthy deployment `d0b11351-675b-470c-8583-27762a5f8851` of the same implementation commit. After release-authorized merge, restore the source to main and connect the gateway to the merged code with its dedicated service configuration. Verify the resulting production commits and readiness again.

The revised Linux container independently passed readiness, the unauthenticated challenge, and SIGTERM shutdown with exit code 0, without OOM, using approximately 2.81 GiB. Latest targeted checks passed 56 PostgreSQL OAuth/shared-tool cases, 14 consent UI cases, 30 HTTP bridge/export cases, and both native/managed real-F16 source acceptance scenarios (201 assertions). Rendered consent was inspected with and without managed routing.

Remaining acceptance: the owner must complete normal OpenAI login and Yello OAuth consent in the private plugin. Use dedicated private cloud test profiles and synthetic content; record the authenticated profile ID, OAuth/reconnect result, and read/write receipts from OpenAI. The create-plugin skill requires the owner to enter credentials, complete MFA, and approve OAuth; do not extract session tokens. Protocol tests, package upload, and public discovery do not prove host acceptance. Marketplace submission remains separate.

Rollback must retain the sanitized source implementation. Delete the source `YELLO_MCP_RESOURCE_URL` variable, then explicitly redeploy the current reviewed source artifact without `--from-source`; hosted calls return a structured disabled error and cloud content writes fail closed. Do not revert to the initial pre-sanitization artifact while Sentry is enabled. The Railway CLI rejects setting an empty value through stdin. Removing only the gateway URL leaves the central hosted content-write prohibition in place. Preserve existing mutation receipts and require inspection before any writer replacement.


Final privacy check found that installed Sentry 10.75.1 resolves `dataCollection: {}` to permissive defaults. Real Bun/Hono transport tests reproduced synthetic content and credential leakage through request data, URL attributes, database/parser exception messages, and serialized non-Error values. Default Sentry fatal/rejection handlers and Better Auth/Better Call error handlers also print raw values. The source Sentry DSN was saved securely and removed; mitigation deployment `4aec5c69-a1c2-41c0-acdf-4554e3a4709a` is healthy.

The correction explicitly disables sensitive collection, removes request data, extras, breadcrumbs and query attributes from exported events/spans, and suppresses exception values while retaining exception types and stack frames. Structured logs retain classes and SQLSTATE. Rejection capture avoids raw warnings; a replacement fatal integration captures first and repeated failures, bounds flushing at two seconds, and exits nonzero. Better Auth uses sanitized diagnostics and converts unexpected errors to a generic APIError after capture, preserving normal OAuth denials. Chat cleanup, retention and OAuth replay logs use the same serializer. Offline SDK transport tests cover actual HTTP traffic, SQL/parser errors, real auth failures, object rejections, and repeated fatal child-process exits. Restore the DSN only after deploying and reviewing this correction, then recheck readiness. This finding does not establish historical retention; no real credentials or content were inspected in telemetry.

Sources: [Sentry SDK migration and collection defaults](https://github.com/getsentry/sentry-javascript/blob/develop/MIGRATION.md), the installed 10.75.1 SDK and Better Auth 1.7.1 implementation, and [process fatal exception handling](https://nodejs.org/api/process.html#event-uncaughtexception).

Telemetry implementation `7431c8fa1354fcaad76a5e6421a9fbfdd3645484` reached healthy source deployment `0d4ffae5-6f98-4d6a-881d-1a7e36066a2b`. Public readiness, resource metadata, both issuer discovery paths, JWKS and MCP challenges passed again. Adversarial review independently passed 67 focused tests and verified a stalled fatal flush exits 1 in 2.02 seconds. The real transport and repeated-fatal fixtures also passed under Linux x64/Bun 1.4.2 without any synthetic marker leakage. Native/managed real-F16 source acceptance passed again with 201 assertions.

The broader server suite passed 1,140 tests, with 125 environment-dependent skips. Earlier DPoP test timeouts came from mismatched invocation and reservation arrival order: asynchronous signature checks could release the second invocation's gate while the fixture awaited the first. Gates now belong to each invocation, share the same durable store, and deliberately exercise reversed completion. Expiry advance, prune-between-releases and replay rejection assertions are retained; twelve consecutive 57-case runs passed. Original production security checks and timeouts were not relaxed. GitHub review and final CI remain pending before restoring Sentry; private OpenAI OAuth/read/write and release-authorized integration remain the completion gates.

Follow-up GitHub review found that the native writer cache's permanent 500-entry limit would exhaust the shared managed service across cloud profiles. Managed mode now admits at most 64 cached writers per verified persistent agent and 500 across the process, expires unused entries after 15 minutes, and evicts the least recently used unused entry under pressure. Active initialization, authorization, sends and recovery are pinned until they finish; recovery rejects an active writer. Capacity errors are transient when every eligible writer is busy. Shutdown stops admission and drains these operations before settling the coordinators. Native cache semantics remain unchanged.

This quota provides fairness per persistent profile, not per human owner. Profiles are created only through verified owner consent. Grant-bound keys remain intact, so reconnects cannot reuse an older grant's ceiling. Eviction removes only the memory entry: it never releases or replaces the durable writer fence. Later writes require exact inspected owner/tail recovery, including uncertain writes; the original mutation receipt remains the evidence to inspect. No content is replayed during eviction or recovery. This favors bounded memory and tenant admission while preserving explicit recovery, rather than silently replacing a writer. Sources: [AWS fairness in multi-tenant systems](https://builder.aws.com/content/3Eupj3d2bo4fEvlzYbICMZNhQ3B/fairness-in-multi-tenant-systems) and [MCP HTTP transport](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/transports.mdx); application writer ownership remains separate from HTTP request/session lifetime.

The writer-pool and HTTP tests cover per-profile and process pressure, idle expiry, busy recovery rejection, failed initialization, shutdown draining, current-token use, narrowed-scope cached receipt denial, deduplication and lost responses. Managed HTTP expiry verifies that uncertainty retains the original dispatched effect, neither an unreviewed resend nor stale recovery claims or appends, and exact inspected recovery succeeds without replay.

Current deployment checkpoint at 2026-10-07 02:31 UTC: implementation `67b627de1c8fa5f1971b8d3e4a441e354b8b5e76` is healthy in gateway deployment `db07a545-17a1-469e-948e-b9ce7d89b186` and source deployment `6e044f2d-0316-4c1b-99cf-a16610bda02b`. Source telemetry is restored with the reviewed sanitization. Gateway inference and backend readiness pass, and public readiness, resource metadata, both issuer discovery paths, JWKS, GET and initialize authentication challenges pass. The Linux image uses 2.801 GiB under its 8 GB limit and shuts down with exit code 0 without OOM.

All five GitHub CI jobs pass for that implementation, and Railway reports the source deployment successful. All eight substantive review findings are addressed and their threads resolved. GitHub's fresh review completed with thumbs-up at 02:19 UTC; fresh adversarial review is clear. The affected native/MCP/privacy suite passes 546 tests (4,304 assertions), focused pool/HTTP/export checks pass 42 (1,196 assertions), and both real-F16 source acceptance scenarios pass again (201 assertions). An independent default-limit probe admits 801 sequential entries across profiles without sticky capacity exhaustion. Root checks and affected typechecks pass.

The same private OpenAI plugin is updated to private version 0.3.1, release `pluginrel_6ac5ab69126c8191bec094f48b2dd5ba`, including recovery instructions. The browser remains at normal OpenAI login: actual OpenAI OAuth, persistent profile ID, and read/write receipts are unverified pending owner login and consent. Main is unmerged and requires explicit release authorization after that acceptance. The source remains pinned to the reviewed branch. For rollback, disable the resource opt-in and redeploy sanitized source deployment `6e044f2d-0316-4c1b-99cf-a16610bda02b`; retain the privacy correction and original receipts.


### Production OAuth handoff correction, 2026-10-07

A fresh OpenAI connection reached Yello sign-in and consent at 17:35 UTC, but the browser sent no owner preparation request. A synthetic public `/mcp/login` request reproduced an empty `oauth_query` in the sign-in continuation. `main.tsx` created a second router and bypassed the shared factory containing the signed-query input rewrite. Startup now calls `getRouter()`, keeping one router configuration and registration. The existing protocol and memory-router fixtures had not exercised the actual browser entry, so their passing results did not establish this handoff.

A new test imports the actual browser entry with browser history and exercises sign-in/consent navigation with repeated, numeric, and escaped signed parameters. It fails against the prior startup with an empty query and passes with the correction. The 30 affected entry/query/login/consent/authentication checks, lint/format, web typecheck and production web build pass. The rewrite remains before search normalization, following [TanStack input rewrites](https://tanstack.com/router/latest/docs/guide/url-rewrites); OAuth signature verification and owner approval remain on the server. Public deployment verification and a fresh owner-started OpenAI connection are still required.


The routing correction `dcdb8a92` is deployed in source deployment `957e0fd3-b507-4495-9d4d-bb39646381a9`; public browser inspection now preserves the exact synthetic signed query through login. Adversarial review also reproduced browser Sentry exporting signed OAuth URLs under its default collection configuration. Browser diagnostics now exclude request data, content, raw exception values, extras, and breadcrumbs, and remove URL query/fragment attributes from events and spans. The public `beforeEnvelope` client hook sanitizes sampling-header transaction names, which retain the original URL independently of event hooks. An actual browser SDK transport test imports production instrumentation with only the DSN/transport replaced: the default baseline leaks synthetic credential markers, while the correction preserves classes, stack frames, trace timings, and HTTP status with no markers in complete outbound envelopes. The 43 affected tests, root checks, typecheck, and production web build pass. This additional privacy correction requires deployment verification before owner consent resumes.


## Consent usability checkpoint, 2026-10-07

The owner reported completing the OpenAI OAuth flow and provided the consent and authentication-complete screenshots. This establishes owner-observed OAuth completion; persistent profile identity and OpenAI read/write receipts still need host evidence.

The previous consent page rendered every loaded agent and every permission inline. An owner with many native sessions had to scroll through the inventory before reaching the permission review and decision. Consent now separates explicit agent selection from permission review. The existing paginated owner query performs server-side name/handle search, and the chosen profile remains visible when the search resets. A short hostname identifies URL-based clients; exact client ID and resource remain available under connection details. No client-brand aliases or OAuth trust rules are added.

Requested permissions remain individually selectable within five groups. Visible summaries name selected access, including publishing, organization sharing and message sending; deselection updates the summary and survives returning to agent selection. The review step does not create a profile or approve OAuth. Creation/approval, denial, uncertain-response locking, cancellation and signed-query preservation use the existing owner flow. The Yello success fallback announces completion and tells the user to return to their app. A redirecting client still receives its registered callback; the client’s authentication-complete page is outside Yello’s consent UI.

The redesign uses the installed [shadcn controls](https://ui.shadcn.com/docs/components/radix/combobox) and their actual [Base UI async combobox API](https://base-ui.com/react/components/combobox). Shared theme tokens and component spacing remain intact. Focus moves to the review heading. Browser inspection uses the real authorization component with a local synthetic provider; it covers desktop/mobile review, keyboard search beyond the first page, scope narrowing, success, denial and request/error states. Deployment and final current-head checks are recorded separately.
