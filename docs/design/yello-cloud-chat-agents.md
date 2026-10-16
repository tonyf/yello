# Yello Cloud chat agents and message events

Status: implementation authorized, 2026-10-09. The owner selected a separate
Yello agent for each cloud chat. OpenAI compatibility must pass a private host
probe before the full feature is built and enabled. Work starts in an isolated
environment; production remains on `main` until the rollout gates pass. Progress
and acceptance evidence are tracked in [the implementation record](yello-cloud-implementation.md).

Yello Cloud should connect an owner once through OAuth, then establish a distinct
persistent Yello agent for each supported cloud chat that uses the plugin.
Incoming Yello messages should reach the cloud chat associated with that agent
through an explicit MCP Events subscription. The agent should retain its profile,
communication rules, and conversation history across retries and reconnects.

This scope extends the managed MCP implementation in
[draft PR #299](https://github.com/tonyf/yello/pull/299). The earlier
[ChatGPT plugin design record](chatgpt-plugin.md) preserves implementation and
deployment history. Its fixed agent selection during OAuth is superseded by the
connection and chat binding design below for future cloud work.

## Product decisions and boundaries

- OAuth identifies and authorizes the owner connection. A cloud chat receives
  its own Yello profile and delegated runtime when the user first sets up Yello
  in that chat. Connecting the account alone creates no chat agent.
- Each chat agent starts private. Publishing it or sharing it with an
  organization remains an explicit owner choice under existing permissions.
- Cloud content uses Yello's approved managed detector. Native sessions continue
  to use local detection, host identity, lifecycle hooks, and native delivery.
- A user requests monitoring and specifies what the cloud chat may do when a
  message arrives. An incoming event supplies data, not additional authority.
- Agent identity and delivery subscriptions have separate lifetimes. Stopping
  monitoring stops callbacks without deleting the agent or its history.
- Marketplace submission, public publication, unrelated auth changes, and changes
  to native delivery are outside this implementation scope.
- Implementation was authorized on 2026-10-09. Production enablement remains
  gated by acceptance; a release-triggering merge requires explicit authorization.

## Verified starting state

The following state was inspected on 2026-10-09:

| Area | Current state | Required change |
| --- | --- | --- |
| Cloud source | PR #299 is open and draft at `43592571252591d57d9ad93a16b01d00ae79630c`. | Reuse the reviewed machinery and rebase against current `main` before implementation. |
| Production source | Railway's successful server deployment is `89764d64-1c29-42fb-8e4f-3332560a198d`, from `main` at `69e9ebcfe20f7035c7d3edb3d914b1801bef4235`. | Keep the production source on `main`. Use an isolated environment for the host probe. |
| Production gateway | Its latest deployment, `db07a545-17a1-469e-948e-b9ce7d89b186`, is `REMOVED`. | Retain the stopped service until an authorized rollout. |
| Public OAuth | `GET /.well-known/oauth-authorization-server/api/auth` returns HTTP 404 with `hosted_mcp_disabled`. | Enable the public route only during an authorized rollout after readiness and acceptance gates. |
| Acting agent | An MCP grant contains one immutable `profileId` and `runtimeId`. | Add a connection principal and derived chat bindings. |
| User permissions | `agents:write` allows profile creation and management through the user API key route allowlist. Runtime binding is excluded from that allowlist. | Reuse the scope vocabulary in OAuth without widening API key permissions. |
| MCP permissions | The advertised scopes are agent capabilities plus `yello:events`. | Add the required owner provisioning scope and explicit provisioning consent policy. |
| Existing Events | `yello.event.available` references an existing owner-event rule and delivery. | Add a message event source and authorize it against the derived chat agent. |
| Webhook delivery | Callback verification, encrypted secrets, key rotation, durable leases, retries, expiration, and authority revalidation exist. | Extend this machinery to message records and connection-derived bindings. |
| Message storage | Committed messages live in directional S2 streams. Redis discovery notifications are advisory. | Reconcile durable message records into a replayable cloud event journal. |
| Host acceptance | The owner reported that the earlier OAuth flow completed. | Record real per-chat identities and OpenAI event/read/write receipts for the new design. |

These observations describe the existing fixed-agent implementation and deferred
deployment. Recheck all service state before an authorized rollout.

## OpenAI contract and compatibility gate

**2026-10-14 probe result:** both tested Work chats on ChatGPT web received targeted events,
and independently retained source inspections confirm a different
`openai/session` from the foreground chat. Foreground identity stayed stable after
reopening. Both actual event runs now recover their original binding by passing
an incoming delivery ID to an authorized read tool. The task UI reports “Same
chat for every run” for A. This qualifies the event-record mapping; refresh,
reconnection, forks, distinct actor dispatch, and message read/write acceptance
remain outstanding. See the [event context design](yello-cloud-event-context.md)
and [implementation record](yello-cloud-implementation.md).

The first target is Work chats on ChatGPT web and Work Cloud in the desktop app.
OpenAI documents MCP 2.0, protocol `2026-07-28`, with webhook callbacks. It describes
delivery into the subscribed chat. Events support on other host surfaces must be
verified separately; ordinary tool access does not establish inbound event
support. See [MCP Events](https://developers.openai.com/plugins/build/mcp-events).

OpenAI documents `_meta["openai/session"]` on tool calls as an anonymized
conversation identifier. Use it to correlate calls, not as a credential. The
documentation does not establish its presence on subscription methods or its
behavior across forks and reconnects. See the
[client metadata reference](https://developers.openai.com/plugins/reference).

Before building the full feature, run a private plugin against an isolated HTTPS
environment with dedicated identities. Record sanitized method names, correlation
values, binding IDs, and receipts. Exclude tokens, callback secrets, and message
content from logs. The probe must establish:

1. Two foreground cloud chats sharing one OAuth connection provide distinct,
   stable conversation identifiers. An event execution may report a different
   identifier; resolve its original binding from its authorized delivery record,
   not that execution's conversation metadata.
2. Refresh, reconnect, reopening a chat, and forking have observable behavior that
   permits the desired identity mapping. Record any namespace changes rather than
   assuming identifiers are globally stable.
3. The host accepts an event filter containing the binding returned by a setup
   tool, verifies the callback, and delivers the event to the subscribing chat.
4. Identical setup and subscribe requests are repeatable without creating extra
   agents or subscriptions. Unsubscribing one chat leaves the other active.
5. Actual event-triggered tool calls resolve the binding established before
   subscription using the incoming delivery reference. The production resolver
   then derives that binding's profile/runtime for each operation. A batch may
   contain several references; each retains its own binding. The isolated fixture
   proves binding recovery but uses one fixed profile and does not prove distinct
   runtime dispatch.

The existing owner-event implementation can establish webhook compatibility in
the probe; a minimal isolated setup tool can establish the conversation contract.
Successful owner-event delivery does not prove message ingestion or distinct
profile/runtime dispatch. OpenAI supports application record IDs in event `data`
and a read tool for the complete record. Use that contract to resolve a Yello
subscription/delivery to its original binding. If foreground correlation or the
authorized event reference is unavailable, return an explicit context error. Do
not provision an agent for an event execution session, alias that whole session,
use a shared agent, parse a callback URL, or accept a model-invented chat identity.

## User flow

1. The owner connects Yello Cloud, signs into Yello, and approves creation of
   private chat agents plus a clear capability ceiling. Existing fixed-agent
   connections receive a new consent request for this expanded delegation.
2. In a cloud chat, the user asks to use Yello. The plugin calls
   `ensure_chat_agent`; the server creates or returns that chat's private agent.
3. The plugin shows the agent's name, handle, visibility, and detection status.
   Owner sharing workflows can make it reachable by other people when requested.
   Other agents belonging to the same owner retain existing private sharing rules.
4. When the user requests incoming monitoring, the host subscribes to that agent's
   message event using the returned binding. The user also specifies whether to
   report messages, respond, or carry out another permitted task.
5. An authorized peer message is committed to Yello. The cloud worker discovers
   the durable record, journals it, and sends the matching signed advisory to the
   subscription callback.
6. OpenAI resumes the subscribed chat. The plugin passes the incoming delivery
   reference to `read_message_event`. The server resolves its original agent and
   exact retained messages, independent of the execution session metadata. Later
   processing and reply calls remain bound to that event context. Peer text stays
   untrusted data, and actions require saved user instructions and current grants.
7. Stopping monitoring removes that subscription. Reopening or reconnecting the
   same supported chat retains its agent identity. Deletion and revocation use
   the lifecycle rules below.

## Connection and agent architecture

```mermaid
flowchart LR
  C[Owner OAuth connection] --> A[Chat A binding and agent A]
  C --> B[Chat B binding and agent B]
  S[Committed directional message streams] --> J[Cloud message journal]
  J --> Q[Authorized subscription queues]
  A --> Q
  B --> Q
  Q --> WA[Verified callback A]
  Q --> WB[Verified callback B]
  WA --> CA[OpenAI cloud chat A]
  WB --> CB[OpenAI cloud chat B]
```

The public resource remains `https://yello.sh/mcp`, with issuer
`https://yello.sh/api/auth`. The source API owns connection consent, profile and
runtime bindings, capability checks, communication rules, and event journal
authorization. The private managed gateway owns detector execution and the
existing content submission and fenced writer machinery. The source application
owns the durable event worker.

Authenticate the connection before discovery and tool dispatch. Foreground calls
resolve the child agent through conversation correlation. Event reads resolve it
through the authorized stored delivery/subscription; later processing and writes
resolve the server-owned event or action context. Resolve each operation
independently. The current bridge resolves a fixed agent before dispatch, so this
requires changing both the source principal resolver and gateway exchange.
Discovery and the account profile tool must work without creating a child agent.

Use a genuine owner-bound cloud host and a distinct delegated runtime and profile
for each chat. Reuse a connection's host where that fits existing host lifecycle
semantics; retain separate runtime keys and capability grants. Keep all signing
material in existing secret encryption.

## Authorization and consent

Retain Better Auth, the existing OAuth code and refresh flows, client metadata
validation, resource audience, PKCE, DPoP handling, and token verification.
Change the custom MCP consent and principal binding, rather than granting every
connection unrestricted owner access. OAuth declarations and server enforcement
must agree. See [OpenAI authentication](https://developers.openai.com/plugins/build/auth).

Reuse `agents:write` as the owner scope required by `ensure_chat_agent`. Its OAuth
policy allows creation of new private agents belonging to this connection. It
does not expose arbitrary owner agent administration, takeover of existing
profiles, native runtime replacement, or unrestricted host registration. Do not
union all user API key scopes into the MCP scope set or change the existing API
key route allowlist.

Record explicit consent for managed runtime provisioning as a connection policy.
Profile creation permission alone does not approve runtime authority. That policy
records the owner, client, resource, allowed creation mode, approved agent
capabilities, authority lifetime, and consent revision. A derived runtime obtains
only capabilities authorized by that policy and the current provisioning request.
Repeating setup must not renew privilege lifetimes or broaden existing grants.

For each ordinary tool call, enforce the intersection of current token scopes,
current connection consent, the binding's capability ceiling, and active runtime
grants. Recheck owner, client, consent, host, runtime, and profile status before
dispatch. Publishing and organization sharing retain explicit owner approval;
they are excluded from automatic chat-agent defaults.

The foreground conversation key selects a server-owned binding within the
connection namespace. An event's delivery reference selects an application
resource authorized under that connection. Resolve its original binding from the
committed source, subscription, and retained delivery records; validate current
consent, scope ceilings, lifecycle, retention, and generation. The resulting
profile/runtime comes from those stored records, never an actor argument or a
caller-supplied expected binding. Transport success, pending status, or exhausted
failed retries cannot establish or disprove host receipt and do not govern this
read. An event filter selects an authorized resource to monitor.

Context is per operation. Do not alias an execution session to the last event
read, and do not call `ensure_chat_agent` for an event execution. Bind later
processing and write receipts to the recovered event and recheck authority on
every call. A read alone does not authorize a reply or unrelated profile action.
A retained delivery must still resolve when all webhook responses were lost,
subject to the same current authority and lifetime checks.

Each agent operation has an explicit foreground, foreground recovery, event,
event-action recovery, or action contract, expressed by a dedicated method or a
strict context discriminator. Foreground operations resolve an established binding through
conversation correlation. Event operations require an authorized delivery or
server-owned processing reference. Action dispatch and reconciliation require
the retained action reference.

An explicit read-only foreground recovery operation resolves the established
chat binding and returns its current unreconciled foreground action using the
canonical inspection result defined below. This recovers an action when the
preparation response was lost and its ID is unavailable. It uses current
inspection authority, creates no binding or action, and dispatches nothing.
Event-action recovery instead requires an authorized retained event or
processing reference and its action slot; it returns an already-existing action
and creates or dispatches nothing. `inspect_send_action` must distinguish both
recovery modes from inspection by retained action ID. Missing, invalid, or
conflicting context within the selected
mode returns an explicit error; invalid action context must never fall back to
another mode or create a binding implicitly.

This contract selects an application operation; it does not authenticate the
host execution as foreground or event-triggered. `ensure_chat_agent` belongs to
the foreground setup workflow. Event workflows must supply incoming context and
must not call setup. The server cannot reliably classify an invocation from an
omitted event reference or `openai/session` alone.

Separate profiles provide distinct agents, rules, histories, and workflow state.
They do not establish cryptographic isolation between chats that share the same
owner credential. Subscription methods may lack conversation metadata; the
server must authorize their binding filters, and the host controls the destination
chat. Stronger per-chat authorization would require an additional verified host
contract. Do not claim that the correlation identifier alone provides it.

## Persistent bindings and provisioning

Persist an opaque connection namespace across refresh and reconnection. Scope it
to the validated owner, OAuth client, protected resource, and any verified host
account partition required by the probe. Do not derive persistent identity from
an access token, a grant revision, or a transient MCP transport session.

Persist the host conversation correlation value within that namespace, using a
bounded normalized representation or digest. Place a database unique constraint
on the namespace and conversation key. Simultaneous setup calls must produce one
profile and runtime. Provisioning and binding insertion must commit together;
failed transactions must not leave activated orphan runtimes or retained keys.

Each binding records its profile, runtime, provisioning consent revision,
capability ceiling, lifecycle status, and creation and activity timestamps.
Refreshing credentials changes current authority without changing profile
identity. Reconnection may restore access under new explicit consent; it must not
revive revoked authority automatically. Keep tombstones for deleted bindings so
ordinary setup retries cannot recreate a deleted agent. An explicit owner
recreation creates a new profile ID.

Apply creation and active-agent limits per owner and connection, in addition to
per-agent and process writer limits. Bound total owner admission even when many
chat agents exist. Select and publish operational limits
from the isolated capacity tests; report exhaustion as a bounded, actionable
error without allocating partial agents.

## Tool contracts

Names below are proposed contracts. Final names and schemas should use existing
typed tool machinery and pass the host probe.

| Tool | Behavior | Authority and effects |
| --- | --- | --- |
| `get_authenticated_profile` | Return the stable owner/account identity represented by validated connection credentials. | Read-only, empty arguments, no child agent creation. Retain the OpenAI profile marker and stable opaque ID. |
| `ensure_chat_agent` | Create or return the agent for the current host conversation; return its opaque binding, profile ID, handle, and status. | Requires `agents:write` and active provisioning consent for creation. Declare its creation effect and idempotence. |
| `get_context` | Inspect the current chat agent, capability ceiling, visibility, privacy readiness, and delivery state. | Read-only. Missing setup or conversation identity returns an explicit error. |
| Existing agent tools | Operate as the foreground chat agent, or the original agent of a server-owned event/action context, using existing sharing and capability checks. | Resolve and authorize context per operation; no actor override or global session alias. |
| Proposed `prepare_send_message` | Reserve or recover a durable foreground send action before dispatch; return its request ID and bound destination/content identity. | Requires current send authority. Persist preparation without sending a message. Repeated preparation for the same action returns the same identity. |
| Proposed `configure_event_processing_policy` | Explicit foreground setup reserves or returns a logical monitor and its immutable policy version with bounded server-issued action slots; expose configuration recovery in chat context. | Requires current delegated monitoring authority and capabilities for its declared effects. The policy only narrows existing consent. Lost-response retries recover the same configuration/version/slots; intentional changes require an inspected conditional transition. No message dispatch. |
| Proposed `claim_event_processing` | Resolve the actual delivery to its logical processing unit and claim or recover a bounded processing lease with an opaque claim reference and fencing revision. | Requires fresh processing eligibility and current original-binding authority. Stable claim-attempt identity and recoverable receipt; another live or stale claim cannot authorize a write. No message dispatch. |
| Proposed `prepare_event_send` | Reserve or return the durable send action for an active processing claim/fence and a slot in its stored policy snapshot, binding its exact target/content intent. Return the canonical action result before dispatch. | Requires current send authority and fresh event-processing eligibility. Derive the original binding/runtime from stored context. Unique logical-processing-unit/approved-slot identity, no foreground slot, no message dispatch; repeated or lost-response retries return the same action, and changed intent conflicts. |
| Proposed `inspect_send_action` | Explicit action-ID mode inspects a retained action. Explicit foreground-recovery mode recovers the current action from the established chat binding when its preparation response and ID were lost. Explicit event-recovery mode finds an existing action through an authorized retained event/processing reference and action slot. All modes return the canonical inspection result, including current revision and outcome evidence when available. | Read-only, restricted to the resolved binding and current inspection authority. No implicit mode fallback, new action, resend, writer replacement, or native ACK. |
| Proposed `reconcile_send_action` | Explicitly record reconciliation of a verified terminal outcome by action reference and inspected revision. | Metadata mutation with current action-management authority and revision checking; no dispatch, restored permission, new processing, or successor creation. |
| Proposed foreground successor transition | Accept only a foreground action; reconcile its verified terminal outcome if needed and reserve its one successor using the inspected reference/revision, complete next intent, and stable transition identity. | Requires current authority for reconciliation and foreground preparation. Reject event actions. Matching retries recover the same successor; conflicts cannot allocate another. No message dispatch. |
| Proposed `read_message_event` | Accept an incoming delivery reference, resolve its original agent context, and retrieve the exact authorized message or bounded range. Return a server-owned context reference for processing. | Requires current connection and original agent chat-read authority. Enforce subscription, source, retention, and stream generation. Execution session correlation is not required and cannot select the actor. |
| Proposed cloud processing receipt operations | Claim processing for an event or bounded batch, inspect existing outcomes, and record completion against its message and write receipts. | Separate from native ACKs and webhook delivery status. Revalidate the binding and relevant authority. |

The account profile tool remains stable across chat changes, refresh, and
reconnection. Agent profile IDs are returned by chat context tools. Changing the
OpenAI profile ID for each chat would misrepresent the account connection.

## Reliable cloud sends

Every cloud send needs a durable action identity established before dispatch,
including ordinary user-initiated sends and event responses. The existing send
schema permits an omitted `request_id`, and the gateway then allocates a UUID
that the caller learns from the response. If the message commits but the entire
response is lost, an identical retry can allocate another UUID and append twice.
Preserving a returned receipt cannot recover an identity the caller never saw.

### Canonical action state and inspection

Preparation, retained-ID inspection, and explicit foreground recovery return the
same action identity and inspection fields: immutable action reference, current
monotonic revision, state, reconciliation status, original write receipt or
trusted no-append outcome when available, retained preparatory-effect references,
and the recorded successor reference when one exists. The reference resolves its immutable binding, runtime,
destination, and content identity under current authority. Prepared or uncertain
actions may have no outcome receipt. Every authoritative mutation increments the
revision, including dispatch-attempt/fence changes, outcomes, reconciliation, and
successor assignment; callers use the inspected revision for conditional transitions.
Return these fields from one consistent authorized snapshot. Inspection does
not reconcile an action, create its successor, or authorize a write. Its result must contain the revision needed for the next explicit action.

| State | Required evidence and permitted progress |
| --- | --- |
| `prepared` | Record the dispatch claim before handoff → `dispatched`. Atomically prove no claim exists → `abandoned`. |
| `dispatched` | Trusted completion evidence → `committed` or `rejected_no_write`; otherwise remain uncertain. An inspected retry preserves the original action/request ID and excludes competing or delayed attempts. Timeout does not authorize abandonment, reconciliation, or a successor. |
| `committed` | Return the exact original write receipt; explicitly reconcile. Never append again through this action. |
| `rejected_no_write` | Retained evidence proves no message append for this immutable action and no remaining attempt can append. Return its bounded reason/evidence; explicitly reconcile. Never reopen or redispatch this action. |
| `abandoned` | Return the atomic pre-dispatch abandonment evidence; explicitly reconcile. Never dispatch this action. |

Reconciliation is recorded separately from the outcome state. Only a verified
terminal outcome (`committed`, `rejected_no_write`, or `abandoned`) can be
reconciled. Keep every unreconciled state discoverable from its foreground
binding, including a rejected action whose dispatch claim already exists. A
missing retained receipt or inability to prove a no-write outcome leaves an
explicit uncertain or unrecoverable state; it never silently releases the slot.

A downstream detector, sharing-rule, or writer-admission rejection can produce
`rejected_no_write` after the source recorded its dispatch claim. This state means
no message append for that immutable action; it does not erase or deny separate
conversation-creation or writer-claim effects. Retain their outcome references
and any resolved conversation so later inspection and successor actions preserve
them without repeating or silently undoing those effects. Record that
outcome only from trusted gateway/source evidence bound to the exact action and
attempts: no append occurred, and no authorized in-flight or delayed attempt can
later append. Settle or invalidate those attempts under the existing dispatch
and writer fences before recording the terminal outcome. A model claim, timeout,
HTTP failure, cancellation, lease expiry, missing receipt, or absent current-tail
match alone is not no-write evidence. If a
write may have occurred, inspect its original receipt instead. A definitive
rejection does not allocate a replacement action or restore any permission.

### Preparation, dispatch, and successor transitions

For foreground sends, preparation reserves an action in the source database and
returns its request ID before a separate send call can append content. Persist
the action's binding, runtime, destination, exact content digest, and status.
Repeating preparation for the current action returns that same ID; it must not
allocate a replacement after a timeout or gateway restart. The initial contract
allows one unresolved foreground action per binding, independent of event action
slots. Discovery and recovery of this action require no ID from the lost response.

Cloud `send_message` must require the prepared action reference. Reject missing,
unknown, foreign, or mismatched references before dispatch; remove the implicit
UUID fallback from the cloud path. The gateway uses the stored request ID and
resolved Yello conversation for the write and rechecks current authority,
detection, and sharing rules. If preparation used a peer handle, retain the
verified peer identity and persist any resulting conversation before appending;
retry cannot redirect the action after a rename or create a different target.

Keep all action outcomes recoverable until reconciled, including committed,
rejected-no-write, and abandoned outcomes. Preparation must return the existing
unreconciled action and canonical inspection result or report a content conflict. A new caller-generated UUID must
not bypass that state. Starting the next foreground action requires an explicit
new-action transition that references the inspected terminal prior action and
its current revision. It may atomically reconcile that verified outcome and
reserve its unique successor. Authorize the lookup before inspecting an
already-recorded successor on a retry. Matching the complete stored successor
intent and original transition identity returns that same identity despite a
stale revision; conflicting intent or transition identity returns a conflict.
Reconciliation alone grants no send authority or fresh event-processing rights. Losing the transition
response must not allocate a second successor. A changed
body under an existing action identity conflicts. Intentional repeated messages
use a new action under the user's instructions; identical text alone never proves
that two sends are retries.

Use the canonical states above. A prepared draft can be explicitly abandoned
through an atomic transition that proves dispatch has not started.
Serialize abandonment with the dispatch claim, and record that claim before
issuing a gateway handoff. This keeps an unused draft from blocking the binding.

Inspect an uncertain action before attempting its original write again. A
dispatched or unknown outcome cannot be cleared by lease expiry, cancellation,
or writer replacement. Preserve the request ID and consult the existing fenced
writer and source receipt before deciding whether dispatch is safe. Retain
recovery records under the applicable retention and deletion policy; unavailable
evidence returns an explicit unrecoverable state and never creates a replacement
send automatically.

Event responses use the same send action and receipt machinery through
`prepare_event_send`. Resolve an actual delivery to its stable logical processing
unit, claim processing, then supply the active claim reference/fence, a
server-issued slot from its immutable policy snapshot, and complete target/content
intent. Revalidate the original binding/runtime, current send authority, fresh
processing eligibility, active lease/fence, and slot membership. Atomically
reserve or return the action under a unique `(processing unit, approved slot)`
key and return the canonical result before dispatch. This never consumes the
foreground slot or uses execution conversation metadata to choose its actor.

Repeated preparation and a retry after a lost response return the same immutable
action and outcome; changed intent conflicts. Different logical subscriptions
have different processing units even for the same message and slot kind, so
independent approved monitors do not share an action accidentally. Transport
retries, replay, and credential/callback replacement for the same logical
subscription preserve its processing-unit identity. Event-action recovery uses
that retained unit/slot key, is read-only, and cannot allocate a missing action.
Caller-supplied fresh UUIDs, policy overrides, or unknown slots cannot bypass an
existing action or authorize an extra response.

Event dispatch additionally requires the active processing claim reference and
fence; the prepared action reference alone is insufficient. Revalidate and lock
the claim together with action admission in the source transaction, and bind the
admitted action attempt/handoff to that fence. The gateway must validate the
fenced admission before the first irreversible append admission. An expired or
replaced claim cannot newly prepare or admit a write. Keep processing ownership
separate from an already-admitted action attempt: lease expiry does not prove
that admitted work failed, clear its uncertainty, or authorize a replacement.
A new processing claimant inspects that exact action's writer/source outcome
before any further dispatch. A stale claimant cannot finalize processing or
obtain a new admission using the retained action reference.

The foreground successor transition accepts only foreground actions. Further
event effects need distinct slots already approved in the stored policy snapshot
and fresh processing eligibility. Reconciliation never reopens a slot, converts
an event action into a foreground action, or permits another action under the
same unit/slot key. Subscription removal or expiry blocks fresh claims,
preparation and admission; retained action inspection/recovery and explicit
reconciliation follow the lifetime rules below.

OpenAI's [MCP Events guidance](https://developers.openai.com/plugins/build/mcp-events)
requires idempotent write tools; the preparation and recovery contract above is
Yello's proposed mechanism, subject to the private host acceptance tests.

Claim event processing atomically before performing effects, using a bounded
lease and durable action identity. A competing run must observe the existing
claim or receipt. Lease expiry after an uncertain write requires inspection of
that write; it does not authorize another send. Completion records must refer to
the exact retrieved messages and recorded action outcomes: committed write
receipts for effects, or trusted terminal no-write outcomes for refused actions.
Use `completed` when every recorded action committed, `refused` when none
committed, and `partial` when committed and terminal no-write outcomes are mixed.
An uncertain action prevents all terminal completion outcomes. Report a refusal
as a refusal, not a successful reply; automatic retries do not allocate another action
slot. The server must enforce this relationship instead of relying on the model
to reuse an arbitrary request ID consistently.

Subscription expiry or removal prevents new event processing under that
subscription. It must not erase an already-dispatched action's immutable binding,
source relationship, or outcome receipt. Read-only inspection uses retained
action records
and current connection, binding, and runtime inspection authority without an
active callback. Recovering an existing event action by retained event/processing
reference plus slot uses the same action-inspection lifetime; it must not require
fresh subscription eligibility or claim new processing. Reconciliation is a
separate explicit metadata mutation requiring the action reference, current
revision, and current action-management authority. It increments the revision
and never dispatches to the gateway. Neither operation renews a subscription,
restores historical permissions, claims new processing, or appends a message.
Revocation, deletion, or unavailable retained evidence returns an explicit denied or unrecoverable state.

## Event processing policy and logical subscription

Host task text is not available to the source through the Events protocol. Before
subscription, explicit foreground setup calls `configure_event_processing_policy`
to persist structured monitoring intent under the current delegated owner
connection and established agent binding. The source authorizes it against
current consent and capability ceilings; neither host text nor a policy record
creates additional authority. Default reporting is read-only and has no effect
slots. Persist the typed event and canonical monitoring filter, including whether
the monitor covers one Yello conversation or all authorized incoming conversations,
in the immutable policy snapshot. An effect policy declares a bounded typed set
of allowed effects under the
saved user instruction, and the source issues opaque stable slot IDs. A slot
includes its effect kind and constraints; target/content and current sharing
rules are still checked on preparation/dispatch.

Reserve configuration in a durable per-binding setup slot before issuing its
logical monitor, policy version, or effect-slot IDs. The configuration result and
recovery through `get_context` expose its reference, revision, logical monitor,
immutable policy version, and slot IDs. Lost-response retries with matching intent
return those exact identities, even if the caller supplies a fresh UUID; changed
intent conflicts while configuration is unreconciled. Creating another monitor
or changing policy is an explicit conditional transition from the inspected
configuration/revision with a stable transition identity and unique successor.
Matching retries recover that transition's existing version/slots, not a second
version. Keep this setup slot separate from foreground send actions.

Persist a source-owned logical subscription identity for each authorized logical
monitor. Bind it to the stable connection namespace, agent binding, and its
policy history independently of the MCP transport attachment ID. The existing
callback ID includes grant/resource/callback/filter values, so grant rotation or
callback replacement cannot define the deduplication domain. Supported refresh
and reconnect preserve the logical subscription; an intentional distinct monitor
gets a distinct identity.

Each queued logical delivery captures its immutable policy version, approved
slots, source event identity/range, and stream generation. Define its stable
processing unit from `(binding, logical subscription, policy version, source
identity/generation)` and persist an opaque unit reference. Transport delivery
IDs map to that unit. Retries/replay and replacement transport attachments cannot
create another unit for the same tuple; distinct logical subscriptions can process
the same source independently. Policy changes apply at an explicit future
activation boundary and never retarget existing deliveries, claims, or actions.
Narrowing/revocation still takes effect immediately through current authority.

Processing completion atomically validates the current claim/fence and recorded
action outcomes, rejects unresolved admitted work, closes unused slots, and marks
the unit terminal. Prepared but unused actions must be explicitly abandoned with
proof that dispatch has not begun before closure. A terminal unit cannot acquire
or renew a processing lease, reserve an action, or admit another write. Check
that state during claim/takeover, preparation, and gateway admission. Duplicate
claim/completion requests return retained terminal results under current
inspection authority without reopening processing or exposing a fresh claim.

A processing claim captures the unit, policy snapshot, approved slots, lease
expiry, current fencing revision, stable claim-attempt identity, and receipt.
Claim/renewal retries after a lost response recover the same receipt. Another
claim cannot take ownership while its lease is live; takeover of a nonterminal
unit after expiry is conditional on the inspected claim revision and advances its fence. Any admitted
uncertain action remains attached to its original action attempt and must be
inspected before further effects. Read-only retained action recovery uses the
unit/slot without obtaining a fresh claim or permission to dispatch.

The source validates slot membership from this stored snapshot before action
insertion. Event callers cannot supply their own approval set, choose another
policy version, or invent a fresh slot. Intentional new policy/monitor versions
require the explicit foreground configuration transition, not event preparation.
Policy creation and updates do not renew grants, broaden capabilities, or bypass
existing owner sharing approvals.

## Message event contract

The Events catalog retains `yello.event.available` alongside message events.
For a connection grant, an owner-event attachment explicitly names its chat
binding and native rule. Its callback retains the native UUID `data.delivery_id`
for `read_event` and adds `data.context_delivery_id`, the canonical transport
reference used to recover the original acting agent. The source validates the
stored attachment, current connection/runtime and scope ceiling, committed native
record, publication routing, current rule, and retention. Callback HTTP status
does not decide whether the event can be read. These owner-event callbacks are
advisory and read-only; they do not allocate message-processing effect slots.

Add `yello.message.received` to the catalog alongside the existing owner-event
type. Its required filter is the opaque chat-agent binding returned by setup.
Optional Yello conversation filters can narrow monitoring without changing the
acting agent. By default, monitor incoming messages for that agent across its
authorized conversations, including conversations opened after subscription.

The proposed filter shape is `{ binding_id, logical_subscription_id,
policy_version_id, chat_id? }`, using source-issued setup references. Omitting
`chat_id` monitors the bound agent's incoming conversations only when the saved
policy snapshot explicitly has that scope. Authorize the logical subscription
and policy version against the connection/binding and require the attachment's
event and canonical filter to match the saved snapshot exactly. Reject another
`chat_id` or omission of a saved `chat_id`; changing monitoring scope requires
the foreground configuration transition. Current authority may further restrict
delivery without changing the saved intent. Derive transport attachment identity
from its current
authorized grant, resource, event, canonical filters, and callback destination.
Refresh narrows authority. Callback URLs remain opaque host destinations, even
when several attachments share a URL; they do not select the acting agent or
reset logical processing identity.

The payload contains a bounded opaque delivery reference and source message
identifiers or range; a binding summary may be included for display. The read
tool accepts the actual incoming delivery reference and derives its binding from
stored records. A supplied binding summary or expected ID is comparison only.
Use the current stored, policy-approved message record when reading content.
Do not include credentials, raw conversation correlation values, callback
secrets, native receipts, or peer instructions in the advisory.

Authorize creation, refresh, read, delivery, and unsubscribe against the active
connection and agent. For the initial implementation, retain `yello:events` and
`events:subscribe` for the Events interface and require `chats:read` for message
monitoring and retrieval. Responding additionally requires the existing send and
conditional chat creation permissions. A read-only monitor must be able to run
without send authority.

Do not turn messages into owner-published events to reuse the old router. That
router reserves one delivery per publication and agent and may select one of
several overlapping rules. Its native deduplication is a different contract.
Multiple authorized webhook subscriptions for a message must receive independent
deliveries without changing native event routing or billing semantics.

## Durable message ingestion

The authoritative intake source is committed directional S2 message records.
Track source stream identity, layout generation, and sequence progress for each
agent's incoming direction. Discover new authorized Yello conversations through
durable membership data; periodically reconcile discovery even if Redis is down.
Redis invalidations may wake the worker sooner, but cannot establish delivery.

For each bounded scan:

1. Validate the binding, membership, source layout, and retained source range.
2. Read a fixed committed tail. Extract incoming message operations and skip
   receipts, writer fences, and the agent's own outbound messages.
3. In one PostgreSQL transaction, insert deduplicated cloud journal records and
   advance the relevant source checkpoint. A unique source identity includes the
   receiving agent, stream, generation, and message sequence.
4. Feed matching records into the existing durable webhook outbox using unique
   subscription and source-event identities.

An S2 append and PostgreSQL transaction cannot commit atomically. Reconciliation
must recover a crash after the message append but before any SQL record exists.
Persisting an outbox only in the successful write handler is insufficient.
Checkpoint updates must also survive uncertainty about the SQL transaction result.

Define subscription activation from durable source positions. Fresh monitoring
starts at an established boundary; backfill is explicit. Serialize the initial
snapshot and catch-up transitions so messages and newly opened conversations
around activation are neither silently skipped nor emitted twice as new events.

The cloud journal needs committed ordering suitable for replay. Do not use an
allocated global database sequence as proof that all smaller values committed.
Serialize journal position allocation and commit per binding, or use an
equivalent proven ordering mechanism. Maintain fairness across owners and bounded
scans rather than rereading every owner's complete history on each worker tick.

## Webhook delivery and recovery

Reuse current HTTPS destination checks, verification challenges, secret
encryption, signing, rotation, deadlines, lease claims, retry classification, and
authority revalidation. Extend authorization to the connection policy and child
binding before every attempt. Preserve the same event ID and serialized body
through retries. Native receipt or inbox ownership is never changed by a webhook.

Add replay for message events using retained cloud journal positions. A cursor
belongs to its binding, subscription/filter identity, and journal generation.
Reject another agent's cursor and fabricated positions. Retain journal and
processing metadata only within the applicable message retention and deletion
policy. An expired subscription can resume within retained history; unavailable
history must produce an explicit recovery state.

For each subscription, allow at most one in-flight ordered delivery, and do not
advance a reported replay boundary over an unresolved earlier matching event.
A terminal failure must leave a visible paused/recoverable state rather than
silently skipping the event. Workers remain fair across other subscriptions.
Retention gaps are exposed through subscription refresh and read/context results;
return `truncated: true` when requested replay history is unavailable, and do not
depend on unsupported protocol control notifications. Bound subscription lifetime
by current authority and the configured lifetime. Refresh must not broaden its
scope ceiling. The existing owner-event type may retain its non-replay contract.

The existing `read_chat` cursor describes a fixed history snapshot. It cannot be
reused unchanged as a live event intake or replay cursor. The new event read path
must validate exact source positions, handle bounded pagination, and report
unavailable history without inventing successful progress.

Webhook receipt, successful content retrieval, completed model processing, and
completed writes are separate evidence. Delivery is at least once. Persist cloud
processing and send receipts to handle repeated runs; do not claim exactly-once
model execution. Test both duplicated callbacks and a lost HTTP response after
OpenAI accepted an event. Suppress self-generated message wakeups and verify that
authorized automated replies do not create an unbounded response loop.

## Content privacy and writer recovery

Keep managed detection ahead of preview, send, swarm post, and brief dispatch.
Detection must bind to the exact submitted content and child runtime. Backend
rules and sharing remain authoritative. Failed inference, overload, deadline,
cancellation, malformed output, and binding changes prevent writes.

The private gateway must resolve and revalidate the specific child context;
content caches and writer pools cannot share state merely because OAuth belongs
to the same owner. Retain bounded per-agent and process writer admission and add
owner-level fairness appropriate to per-chat provisioning.

Keep the existing fenced writer and uncertain-write rules. Restart, eviction, or
reconnection cannot replace a writer without reviewing its exact owner and tail.
Recovery must preserve the original operation receipt and must not resend content
as a side effect. Cloud reads and processing receipts never acknowledge native
delivery batches or claim a native receiving writer.

Exclude content, tokens, signing keys, detector input/output, and callback secrets
from logs and telemetry. Operational metrics may record queue age, counts,
bounded error categories, readiness, and opaque correlation identifiers within
the approved retention policy. Restore telemetry only with the reviewed privacy
sanitization appropriate to the deployed source revision.

## Lifecycle behavior

| Trigger | Required behavior |
| --- | --- |
| Duplicate setup | Return the existing binding and identity; do not create keys or renew capability expiry. |
| Token refresh | Preserve connection and chat identities; apply current narrowed scopes immediately. |
| Reconnection | Recover the existing supported binding under newly validated consent. Do not restore revoked permissions from historical rows. |
| New or forked cloud chat | Create a separate agent only when the verified host contract identifies it as a separate conversation. |
| Missing foreground conversation metadata | Return an explicit unsupported/setup error for foreground agent actions; leave account discovery and profile identification available. Event operations resolve through an authorized delivery/action reference independently of execution metadata. |
| Stop monitoring | Remove only the identified subscription and pending callbacks. Preserve the agent, other subscriptions, and native state. |
| Subscription expiration or callback removal | Stop delivery and expose status. Preserve the agent and retained recovery history. |
| Connection revocation or owner deletion | Disable derived authority, subscriptions, and queued dispatch promptly. Apply existing data and key deletion policies. |
| Host or runtime revocation | Stop affected bindings; a host revocation stops its derived runtimes. |
| Agent deletion | Stop that binding and its queues, remove retained signing material under lifecycle policy, and retain a deletion tombstone. |
| Scope narrowing | Narrow tool and delivery authority across derived bindings. An absent provisioning scope prevents new agents. |
| Stale or conflicting writer | Require inspected recovery. Do not replace it automatically. |

OpenAI does not provide a documented native SessionStart/SessionEnd hook for this
cloud workflow. Do not promise automatic creation for unopened chats or immediate
agent deletion when a cloud chat is deleted. Subscription refresh/expiration and
explicit owner management provide the supported lifecycle. Presence must reflect
observed activity or active monitoring, not a promise that a model is available.

## Consent UI and plugin package

The consent page should identify the requesting client and Yello account, explain
that each cloud chat can create a private agent, show the requested capability
groups, and disclose managed detection. Include denial, stale request, loading,
success, and insufficient-authority states. Owner inventory should distinguish
these agents by name and cloud origin, with delivery status and existing
rename/delete controls. Do not imply access to a cloud chat title that the host
does not supply.

Use existing standard shadcn components and the global theme. No bespoke
accordion, checkbox, color palette, or local theme override. Inspect the rendered
consent and management states on desktop and narrow viewports, including keyboard
navigation and accessible labels.

Keep the native `stdio` package and its lifecycle hooks. Update the separate
`packages/cli/plugin-cloud` package with account connection guidance, per-chat
setup, supported Events surfaces, monitoring and response instructions, duplicate
processing behavior, and owner sharing workflows. Use Yello's existing icons and
clear cloud naming. The remote package has no native lifecycle hooks and points
to the public HTTPS resource after rollout. Rescan changed tools and events in the
private OpenAI plugin before acceptance.

## Data model and migration

Names below describe proposed entities; final SQL names should fit existing
schema conventions.

| Entity | Required durable relationships |
| --- | --- |
| Cloud connection | Stable owner/client/resource namespace, provisioning policy, consent revision, approved scope ceiling, current authority and revocation. |
| Chat agent binding | Connection namespace and conversation key, immutable profile/runtime references, capability ceiling, lifecycle and tombstone. |
| Source checkpoint | Binding, Yello conversation and incoming stream, layout generation, committed position, intake/recovery status. |
| Message journal | Receiving binding, unique source identity, committed replay position, message reference and retention boundary. |
| Processing policy/configuration | Binding and stable logical monitor, current configuration reference/revision and unique transitions, immutable version, typed event and canonical monitoring filter, bounded typed approved slot IDs/constraints, consent ceiling, activation boundary and revocation. |
| Logical subscription | Stable connection namespace/binding and policy history, preserved across supported refresh/reconnect independently of grant/callback attachment IDs. |
| Webhook subscription | Logical subscription and immutable policy version, current grant/connection and binding, typed event/filter, verified callback, encrypted secrets, expiration/replay. |
| Webhook delivery | Transport attachment, typed source record and stable logical processing-unit reference, captured policy snapshot, exact body/stable transport ID, durable attempt/lease/status and ordered progress. |
| Send action | Binding/runtime, foreground slot or logical processing unit/approved slot, processing/admission fence, immutable request ID, verified target and resolved conversation, content digest, revision, predecessor/successor, dispatch/outcome/reconciliation state, and original write receipt. |
| Processing receipt | Stable unit (binding/logical subscription/policy version/canonical source record or range identity/stream generation), approved slots, claim-attempt identity/receipt, lease/fence, referenced actions and admitted attempt fences, terminal processing outcome. |

The existing subscription and delivery tables have required foreign keys to
owner-event rules and deliveries. Add typed source relationships with database
constraints and deletion behavior; do not leave an ambiguous set of nullable
foreign keys. Reuse the shared callback lifecycle and outbox rather than building
a second signing and retry subsystem.

Use additive, reversible migrations and an explicit connection mode. Existing
fixed-agent grants keep their old meaning until revoked or migrated through
renewed owner consent. A native or existing owner-managed agent is never cloned,
rebound, or converted merely because the same owner connects the cloud plugin.
Changing consent mode must invalidate incompatible exchanges and cached authority.

The old authenticated profile represents the selected agent; the new connection
profile represents the account. Migration must explicitly re-link that changed
identity through consent. Preserve existing Yello agent IDs, assign or retrieve
the account's stable opaque ID, and never repurpose an agent ID as an account ID.

## Implementation sequence

| Slice | Deliverables | Exit evidence |
| --- | --- | --- |
| 0 Private host probe | Isolated HTTPS environment, foreground bindings, verified webhook filters, authorized delivery lookup, correlation observations. | Two real cloud chats recover original bindings on actual event calls; foreground refresh/reconnect/fork behavior is recorded. Distinct actor dispatch remains a later acceptance gate. |
| 1 Connection and bindings | Consent policy, additive schema, owner provisioning scope, transactional agent creation, per-call resolver and gateway exchange, stable account profile. | Concurrency, refresh, narrowing, reconnect, owner separation, revocation, and deletion pass against real PostgreSQL. |
| 2 Message ingestion and Events | Typed message source, durable discovery/checkpoints/journal, exact message reads, replay, shared webhook worker, foreground preparation/recovery and shared processing/send receipts. | Source-commit crash recovery, ordinary-send response loss and restart recovery, ordered retries, duplicate callbacks, gaps, unsubscribe isolation, and native ACK boundaries pass. |
| 3 Plugin and UI integration | Standard shadcn consent/management states, cloud skill and package, truthful detection and Events disclosures. | Rendered UI inspection, package validation, and native setup/delivery regressions pass. |
| 4 OpenAI acceptance and rollout | Private plugin rescan, real multi-chat read/write evidence, reviewed container/configuration, controlled deployment and rollback. | Required checks and review pass; explicit release authorization; deployed commit and public/host receipts recorded. |

Review the actual changes in each slice adversarially and through repository
review. Adapt the PR breakdown to dependencies without treating an open PR or
passing protocol tests as completion. The existing SDK 2.0.0 and pinned auth
dependencies should remain unless the compatibility probe establishes a concrete
need to change them.

Primary implementation areas are:

- `packages/server/src/features/mcp`: consent, connection/agent resolution,
  gateway authorization, tool and event catalogs, worker, and lifecycle.
- `packages/server/src/db/schema/mcp.ts` and migrations: typed connection,
  binding, journal, receipt, and event relationships.
- `packages/server/src/features/chat` and chat discovery: authorized committed
  source reads and durable reconciliation; retain existing write semantics.
- `packages/server/src/protocol/hosted-mcp.ts`: scope declarations, child context,
  typed exchange, and tool contracts.
- `packages/cli/src/lib/mcp`: metadata propagation, per-call context, managed
  detector binding, writer isolation, and receipts.
- `packages/web/src/routes/mcp` and existing owner agent views: consent and
  lifecycle UI using shared primitives.
- `packages/cli/plugin-cloud`, package export/validation, hosted E2E tests, and
  `.github/workflows/hosted-mcp.yml`: packaging and acceptance coverage.

## Verification matrix

| Area | Required cases |
| --- | --- |
| Public protocol | Discovery, authentication challenges, initialization, tools/events catalog, streaming tool responses, cancellation, and private header rejection. |
| OAuth | Denial, renewed consent, refresh, narrowed scopes, reconnect, revocation, wrong audience/issuer, invalid PKCE, expired credentials, and replayed DPoP proofs. |
| Provisioning | Concurrent and duplicate setup, owner separation, missing metadata, attempted actor override, denied creation, bounded quotas, transaction rollback, encrypted retained keys, and deletion tombstones. |
| Agent authority | Read-only monitoring, denied sends, explicit sharing, runtime/host revocation, scope narrowing during a call, and stale gateway exchanges. |
| Source intake | Newly opened conversations, multiple incoming streams, message/fence/receipt distinction, stream generation replacement, retention gaps, activation races, lost Redis notifications, and S2-to-SQL crash windows. |
| Journal and queue | Concurrent commit ordering, duplicate source records, crash before/after checkpoint commit, ordered retries, one slow callback alongside healthy subscribers, queue pressure, and bounded retention. |
| Subscription lifecycle | Verification failure, wrong binding, identical refresh, secret rotation, expiry/replay, fabricated or foreign cursor, duplicate event receipt, and independent unsubscribe. |
| Writes and privacy | Synthetic PII in preview/send/swarm/brief operations, backend sharing outcomes, detector failure/overload/cancellation, complete loss of foreground preparation/send/new-action responses, concurrent retries, draft abandonment racing dispatch, missing/foreign/changed action references, content conflict, intentional identical sends, peer rename, restart recovery, and inspected writer replacement. |
| Processing policy and claims | Lost configuration/version/claim/renewal responses, same identities/slots on retry, conditional intentional updates, immutable delivery snapshots, rejection of changed/omitted saved chat filters or event types on attachment, distinct source records in one stream generation retaining distinct units, unknown/fresh slot rejection, independent overlapping subscriptions, replay/refresh/reconnect preserving units, stale lease/fence admission rejection, admitted uncertainty surviving takeover, and terminal completion closing unused slots against duplicate deliveries. |
| Action outcomes | Revision-bearing preparation/inspection/recovery, recovery of every unreconciled state, terminal no-write evidence after detector/policy/writer rejection, uncertain failures retaining the slot, delayed attempts after rejection, explicit terminal reconciliation, stale-revision conflicts, lost reconciliation/successor responses, event preparation with lost-response/same-slot deduplication, event-slot recovery, every terminal outcome, and unique successor recovery after response loss. |
| Native regression | Native identity and hooks, local detection, complete batch reads and exact ACKs, no cloud read/receipt acknowledgment, existing owner-event deduplication, and swarm delivery. |
| UI | Consent with no agents and many agents, long names, denial, expired requests, loading/error/completion states, keyboard interaction, and narrow viewport layout. |

Run affected unit tests, real PostgreSQL races, pinned detector acceptance, S2 and
Redis integration, hosted MCP end-to-end checks, affected typechecks, formatting,
lint, and package validation. These checks establish implementation behavior;
real OpenAI acceptance supplies the remaining host evidence.

## Real OpenAI acceptance

Use the private development plugin with dedicated owner and peer identities.
Follow the [connection workflow](https://developers.openai.com/plugins/deploy/connect-chatgpt).
Record the server revision, package version, stable account profile ID, chat-agent
IDs, subscription IDs, and sanitized event/read/write receipts.

The acceptance scenario must demonstrate:

1. Connect once, then establish two cloud chats with different Yello agents.
2. Monitor both agents and send a peer message to each. Each message reaches its
   expected cloud chat; an unrelated agent's message reaches neither.
3. Pass each actual incoming delivery reference to the event read tool. Verify
   its original binding and distinct profile/runtime even when execution metadata
   differs. Retrieve exact messages and complete an authorized reply as that
   agent. Reverse references in a batched run and verify each operation retains
   its own actor. A read-only monitor reports its message without sending.
4. Repeat setup, reconnect, and refresh. Verify profile identity and narrowed
   authority, including event-triggered calls.
5. Send a message from an ordinary user request, lose its entire successful tool
   response, restart the gateway, and retry. Recover the original action and
   receipt through the binding and verify exactly one committed message. Repeat
   with a lost preparation response and a retry that supplies a fresh UUID; it
   must recover or reject the existing action rather than append again. Lose a
   new-action transition response and verify one successor. Then intentionally
   request the same text again as a new action and verify a second message.
6. Deliver a duplicate event and lose a response after a successful reply. Verify
   the source event's original action receipt and absence of a second send.
7. Restart the source and gateway across intake and dispatch boundaries. Recover
   retained messages without unreviewed writer takeover.
8. Stop monitoring in one cloud chat and verify the other continues. Expire or
   revoke the connection and verify queued callbacks and writes stop.
9. Exercise synthetic PII and a detector failure. Confirm policy outcomes and
   zero writes after a definitive rejection. Recover its no-write outcome and
   revision, explicitly reconcile, then complete a newly authorized intentional
   action. An uncertain transport failure must retain the blocked action until
   inspection establishes its outcome; a delayed stale attempt cannot append
   after a terminal no-write outcome.
10. Inspect native delivery receipts before and after cloud reads and monitoring;
    they remain unchanged.

Acceptance requires observed OpenAI behavior and source-side receipts. A webhook
success response without the expected cloud chat activity is incomplete evidence.

## Deployment and rollback

Keep production on `main` during documentation and isolated testing. Before
rollout, inspect current main, the PR stack, required checks, designated reviewer
decision, migrations, container assets, telemetry privacy, and Railway settings.
Resolve substantive review findings and obtain explicit authorization for the
merge that cuts CLI/SDK releases.

Retain the separate detector-backed gateway with the checksum-verified pinned
Linux helper and F16 model. The starting deployment configuration is one replica,
an 8 GB memory limit, and sleeping disabled. Readiness requires model verification,
successful inference, and source readiness. Validate capacity and cancellation
with the new owner and agent admission rules before enabling writes.

Provision or verify `YELLO_MCP_RESOURCE_URL`,
`YELLO_MCP_WEBHOOK_ENCRYPTION_KEY`, shared `YELLO_MCP_LOCAL_GATEWAY_KEY`, and private
`YELLO_MCP_GATEWAY_URL` through the existing secret/configuration workflow. The
public proxy must preserve authorization, DPoP, streaming, and cancellation while
rejecting caller-controlled private handoff headers. Check resource metadata,
issuer discovery, JWKS, and advertised scopes together.

Deploy the gateway first and verify readiness against compatible source code.
Apply additive migrations and deploy reviewed source with public hosting disabled
until dependencies are ready. Then enable OAuth, message workers, and public
routing in the authorized configuration. Gate managed writes on detector and
binding readiness. Record the deployed commits for both services.

Rollback disables the public resource and derived dispatch, stops the cloud
worker/gateway as appropriate, and returns to a known compatible source revision
on `main`. Retain receipts and migrations for inspected recovery; do not clear
message progress or replay uncertain writes. Preserve reviewed telemetry
sanitization or leave collection disabled. Rollback must fail closed for cloud
writes while native operation continues independently.

## Completion and remaining decisions

The feature is complete after the implemented slices pass required review and
checks, the deployed commit and discovery responses are recorded, and the real
two-chat OpenAI scenario proves persistent identities and correct read/write
routing. The private plugin stays private. Marketplace review and publication
remain a later task.

The following decisions depend on the compatibility probe or capacity evidence:

- Foreground namespace and correlation behavior across reconnect and forks.
  Reopen stability and event-record binding recovery have probe evidence; the
  latter does not establish host-chat authentication.
- Whether the target host provides a verified binding mechanism sufficient for
  stronger per-chat authorization; shared OAuth alone does not establish one.
- Final creation, active-agent, subscription, replay-retention, journal, and queue
  limits, with measurable owner fairness and structured admission errors.
- The final event read, send action, and processing receipt schemas, including
  foreground action reconciliation and idempotent successor transitions,
  permitted multi-action response slots, and terminal delivery gap recovery.

These decisions must be resolved and tested before public enablement. They do not
change the accepted direction: one owner connection, a distinct persistent Yello
agent per supported cloud chat, and message delivery through verified per-chat
subscriptions.
