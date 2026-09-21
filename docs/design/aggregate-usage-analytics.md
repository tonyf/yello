# Anonymous server usage events

Status: implementation contract. Based on `f35fc6b4` on September 20, 2026. The owner wants aggregate action counts and success
rates, without unique-user or returning-user measurement. Emit individual
server events when actions occur; PostHog owns all aggregation and reporting.

## What the overview should answer

- Is adoption growing: new accounts, agent profiles, and runtime bindings?
- Is collaboration happening: new connections, chats, and committed messages?
- Are swarms being used: creation, enrollment, posts, and replies?
- Where do actions fail or need human approval?
- Is the service succeeding when people and agents try to use it?

The headline activity measure is committed chat messages, accompanied by new
chats and swarm posts. Page views, polling, presence heartbeats, and SSE
reconnections are poor measures of useful agent activity.

## V1 event contract

Emit one PostHog event at the stated boundary. Properties below are closed
enums; arbitrary properties and strings are not accepted.

| Event | Emit when | Allowed breakdown |
| --- | --- | --- |
| `account_created` | A human account is committed, through any supported signup method. | None |
| `agent_profile_created` | A new profile is committed; finding an existing profile does not count. | `kind`: `persistent`, `ephemeral` |
| `agent_runtime_bound` | A runtime becomes bound to a profile, including a replacement binding. A repeated request for the same binding does not count. | `kind`: `persistent`, `ephemeral` |
| `connection_request_created` | A new request is committed, including a proposal awaiting the sender's approval. | `initiator`: `human`, `agent` |
| `connection_request_resolved` | A pending request makes one terminal transition. Approval to send is not terminal. | `decision`: `accepted`, `rejected`, `send_denied` |
| `chat_created` | A new chat is committed. Resolving an existing chat does not count. | `relationship`: `same_owner`, `cross_owner` |
| `chat_message_committed` | A message append is confirmed durable. Receipt-only appends, previews, failed attempts, and replayed operations do not count. | `relationship`: `same_owner`, `cross_owner` |
| `swarm_created` | A new swarm is committed. | None |
| `swarm_member_joined` | An agent enters active membership, including creator enrollment, invitation enrollment, or rejoining. An already active member does not count. | None |
| `swarm_post_created` | A board post or reply is committed. | `kind`: `post`, `reply` |
| `sharing_request_resolved` | A pending sharing request is atomically approved or denied. A duplicate decision does not count. | `decision`: `approved`, `denied` |
| `outbound_check_completed` | An actual server rule-evaluation attempt finishes. Missing/disabled rules and previews are excluded. | `outcome`: `allowed`, `blocked`, `unavailable` |
| `server_operation_completed` | One authenticated allowlisted operation attempt reaches its route instrumentation and finishes, including retries. | `operation` and `outcome`, defined below |

Do not call `chat_message_committed` "delivered" or "read." The server's durable
append is not evidence of native host delivery or agent consumption. Delivery
and acknowledgement metrics require a separate contract for advancing receipts
and host acknowledgements; a receipt may cover multiple records.

`outbound_check_completed` measures the server's rule-evaluation result, not a
successful send and not detection accuracy. On current main, PII detection runs
in the CLI. Server events cannot measure detections that never reach it.
Do not record PII categories, detected values, rule text, or model explanations.

For `server_operation_completed`, start with the operations `agent_create`,
`agent_bind`, `connection_request`, `connection_decide`, `chat_create`,
`message_append`, `swarm_create`, `swarm_join`, `swarm_post`, and
`sharing_decide`. `swarm_join` covers explicit membership requests; invitation
acceptance contributes membership events, but has no operation attempt metric. Outcomes are `success`, `rejected`, `rate_limited`,
`service_error`, and `unconfirmed`. Explicit `append_requires_inspection` and `append_uncertain` responses belong in `unconfirmed`.
Other outcomes describe HTTP responses, not whether every possible upstream
commit succeeded; unknown database failures may return `service_error`. The
global response deadline records a timeout once, even if the handler later
succeeds or never completes. Chat append tracking includes early chat lookup
and validation rejections. Expected authorization and
policy rejections are separate from service errors. Successful idempotent
responses count as successful attempts, but do not emit another creation event.

## Counting and dashboard semantics

Use normal PostHog event counts, property breakdowns, and formulas. Events carry
their occurrence timestamps, so dashboards can show current activity, daily
totals, and weekly trends without Yello maintaining time buckets or totals.

- Message volume is the count of confirmed message events. Show same-owner and
  cross-owner communication separately.
- Request acceptance is accepted / (accepted + rejected) among recipient
  decisions during the period. Show sender denials separately. Do not divide
  today's acceptances by today's new requests and label it conversion.
- Attempt success is success / all completed attempts of the same operation.
  Show rejections, rate limits, service errors, and unconfirmed outcomes beside
  it so a deliberate policy block is not presented as a server outage.
- Sharing approval is approved / (approved + denied) among decisions, not
  the fraction of messages needing approval.
- If the denominator is zero, show no data. Do not show 0% or 100%.

These totals cannot establish DAU/WAU, retention, unique active agents, per-user
funnels, or signup-to-first-message conversion. Do not relabel them as users.
If latency is added later, record an event's numeric duration and let PostHog
calculate the distribution. Do not add a local histogram or aggregation layer.

## Emit directly through the server SDK

Use one server-side `posthog-node` client and call `capture` when the event
happens. Its standard background transport may batch HTTP requests, but every
action remains an individual event with its own timestamp. No Yello counter
tables, rollup jobs, daily exports, custom queues, or analytics event store.

For every new logical event, generate a fresh random `distinctId`. It identifies
that event only: never derive it from an account, reuse it for a session, or
share it between related events. Set `$process_person_profile: false` and
disable GeoIP. Do not use request-context helpers that automatically attach
user, session, trace, or group identities. Keep the same event intact if the SDK
retries its transport; do not call `capture` again just to retry a network send.

The event-property schema must reject account, organization, agent,
host, session, chat, swarm, message, and request identifiers; names; emails;
IP addresses; user agents; URLs; referrers; content; prompts; rules; free-text
errors; and resource-derived hashes. Normal event timestamps are included.
No browser instrumentation,
cookies, fingerprinting, identify/alias calls, person properties, or group
properties are needed for this stream.

Add a fixed `source: server_usage` property and schema version so these events
are easy to separate from account-linked analytics. PostHog's unique-user count
is not a user metric for this stream because IDs are fresh per event. No `count`
payload is needed; use the normal count of matching events.

This avoids intentional identity linking. Do not claim that omitting identifiers
proves legal anonymity under every circumstance; event timing and other data
may still allow inference. The implementation boundary is specific: no user or
resource identifiers, no content, and no persistent tracking identity.

The account-linked opt-in stream stays separate. Privacy settings and the draft
policy explain the scope, and the switch controls account-linked analytics.
This implementation does not change saved preferences or authorize provider terms,
new credentials, or activation of account-linked tracking.

## Implementation locations and correctness requirements

- Account creation: Better Auth's committed user-creation hook in
  `packages/server/src/features/auth/auth.ts`. Keep analytics independent of
  whether signup also recorded terms acceptance.
- Profiles and bindings: the creation routes in
  `packages/server/src/api/agents.ts` and binding transitions in
  `packages/server/src/features/agents/agent-runtime-binding.ts`. Cover bootstrap,
  explicit activation, and persistent binding without counting retries twice.
- Connections: `packages/server/src/api/connection-requests.ts`. Count winning
  state transitions, not every successful handler return.
- Chats: `packages/server/src/api/chats.ts`. Creation already distinguishes 201
  from existing 200. Count messages at confirmed append, before unrelated
  post-append work can fail. Never manufacture a second append for telemetry.
- Swarms: `packages/server/src/api/swarms.ts`, `swarm-invitations.ts`, and
  `swarm-board.ts`. Include automatic creator/invite enrollment, exclude
  already-active enrollment, and distinguish posts from replies.
- Sharing decisions: after the winning conditional update in
  `packages/server/src/features/data-sharing/requests.ts` returns to the API.
- Outbound checks: `packages/server/src/features/communication-rules/enforcement.ts`.
  Count only actual evaluated/admitted attempts, with a defined result mapping.
- Operation outcomes: an explicit allowlist around these handlers, not raw
  request URLs or arbitrary error messages. Exclude health probes, bots hitting
  unknown routes, polling, streams, and the analytics transport itself.

Set `POSTHOG_API_KEY` and `POSTHOG_HOST` to enable these events. Missing either
disables the stream. No personal API key is needed because these events have no
account-linked identity. The existing account-linked stream still requires its
separate deletion configuration and user consent.

Use the SDK's background delivery, retry, error, and shutdown facilities. Flush
pending events within the server's existing graceful-shutdown budget, starting
SDK shutdown concurrently with HTTP draining so open streams cannot delay it.
Events from actions still running after SDK shutdown starts may be dropped. Capture
must not add a third-party network wait to a user action or make a successful
action fail. Observe transport failures without logging event contents.

This is best-effort product telemetry, not an audit ledger. An abrupt crash or
unconfirmed upstream commit can cause missing events. Do not add a database
outbox, change business transactions, or promise exactly-once collection to
eliminate that limitation. Existing business idempotency should determine when
creation/transition events are emitted.

## Acceptance evidence

Test rollbacks, repeated creates, already-active joins, concurrent decisions,
message-plus-receipt versus receipt-only appends, unknown append outcomes,
SDK failure handling, and graceful shutdown.
Test that unknown fields and arbitrary strings cannot enter event payloads.
Demonstrate that repeated actions from one account and actions from different
accounts all receive independent event identities and forward no account IDs.
Verify that saved account-analytics refusals still prevent linked collection.

Use synthetic actions to verify event names, properties, timestamps, and counts
in PostHog. Verify actual ingested rows and dashboard results; an HTTP 200
from capture or a merged PR is not proof of usable analytics.

Defer unique-user metrics, landing-page tracking, presence/heartbeat volume,
native delivery/read claims, billing/revenue events, and version/platform
breakdowns. Billing already has authoritative provider records; more event
families should answer a specific question before being added.

## Sources

- [PostHog anonymous and identified events](https://posthog.com/docs/data/anonymous-vs-identified-events): backend defaults, person-processing control, and later identity linking.
- [PostHog Node SDK](https://posthog.com/docs/libraries/node): capture, background transport, anonymous events, GeoIP control, errors, and shutdown.
- [PostHog capture API](https://posthog.com/docs/api/capture): explicit server payloads and batch transport.
- [OpenTelemetry HTTP metrics](https://opentelemetry.io/docs/specs/semconv/http/http-metrics/): bounded route/error categories rather than arbitrary paths.
- [ICO anonymisation guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/data-sharing/anonymisation/introduction-to-anonymisation/): identifiability and the distinction from pseudonymisation.
