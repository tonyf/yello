# Yello ChatGPT plugin

Status: draft implementation, 2026-09-30. No release, installation into Tony's
account, hosted deployment, or plugin publication is part of this change.

The work starts from `main` at `860e86a2` and incorporates the native MCP work in
PR #229. The current session-end and archive paths remain authoritative: ending
an owned ephemeral session expires its runtime; archiving retires the owned
runtime; persistent and borrowed identities keep their existing lifecycle.
Existing event-router PRs #268 and #269 remain separate dependencies and are not
modified by this stack.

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

Classic/web ChatGPT support requires an OAuth 2.1 protected resource server and an
explicit privacy placement decision. The current native MCP relies on local
credentials and PII detection. Moving those responsibilities to a hosted server
would change the established boundary; this draft does not make that choice.
Hosted OAuth and full event lifecycle acceptance remain outstanding.

## Hosted implementation follow-up

The owner authorized option A on 2026-09-30: implement hosted OAuth, MCP, and event
plumbing in draft PRs with the current authorization policies. Keep outbound
content blocked while choosing between Yello-hosted PII detection and a
user-controlled local bridge. Deployment, publication, and real credential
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
outbound content remains blocked pending the owner's privacy choice.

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
or production migration is authorized. The hosted privacy choice remains pending.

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
