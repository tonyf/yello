# Resolve Yello Cloud event context

Updated: 2026-10-14 06:00 UTC. Both private OpenAI event runs recovered their original bindings.

## Supported data flow

OpenAI's [MCP Events guide](https://developers.openai.com/plugins/build/mcp-events)
supports application record IDs in an event's `data`, filtered subscriptions, and
a read tool that retrieves the full record. Its
[MCP server guide](https://developers.openai.com/plugins/build/mcp-server) requires
authorization on every request. The
[metadata reference](https://developers.openai.com/plugins/reference) does not
specify an event invocation's original conversation ID.

Use those supported event and tool primitives to resolve a Yello-owned record:

```mermaid
flowchart LR
  F[Foreground chat binding] --> S[Authorized subscription]
  S --> D[Durable delivery and original agent binding]
  D --> E[Signed event containing delivery_id]
  E --> R[Authenticated read tool with delivery_id]
  R --> V[Validate current authority and stored delivery]
  V --> A[Original binding and agent context for this operation]
```

The host's event execution can have a different `openai/session`. That observation
does not select a new agent. The server resolves the original binding through its
delivery and subscription records. An expected binding supplied by the caller is
only a comparison; it cannot select the agent.

## Authority and lifetime

- Authenticate the owner connection first. Require current consent, token scopes,
  active host/runtime/profile, and the relevant binding capability ceiling.
- Look up the delivery under that connection. Require the original subscription,
  committed source record, current retention and subscription lifetime, and live
  callback scope ceiling. Reject unknown, foreign, expired, or removed references.
- Derive the profile and runtime from stored binding records. Never accept an
  acting profile, runtime, or caller-created chat identity in tool arguments.
- Keep context per operation. A batch can contain multiple event references;
  never alias an entire execution session to whichever event was read last.
- Bind later processing and send actions to the original event context. Revalidate
  their current runtime authority and durable action receipts on every call.
  Context retrieval alone does not approve a message or unrelated profile write.
- Define explicit foreground, read-only foreground/event action recovery, event,
  and retained action operation contracts. Foreground recovery finds an existing action when
  its preparation response and ID are lost; it creates no action or binding and
  cannot dispatch. Invalid context must not fall back to another mode. Metadata
  cannot classify an omitted event reference or authenticate execution type.
- Subscription removal stops fresh processing. An already-dispatched action's
  outcome remains inspectable through retained action authority without an active
  callback. Reconciliation is an explicit revision-checked metadata mutation,
  separate from inspection; neither operation restores consent or appends content.
- Production event effects use a durable logical subscription/policy/unit, an
  approved stored slot, and an active claim fence. Transport/grant changes do not
  reset logical deduplication. Completion settles outcomes and closes unused
  slots; retained terminal units cannot authorize another action.
- A callback can already have reached the host before its HTTP response commits,
  or after every response is lost and retries terminate as `failed`. Transport
  state cannot disprove host receipt. Current authority and retained delivery
  context govern resolution; it does not acknowledge native delivery.

This proves which binding owns the selected event. It does not authenticate the
execution as that host chat. Chats sharing an owner credential do not have
cryptographic isolation; a caller authorized for both records can select either.
Stronger host-chat isolation still needs a verified host contract.

## Isolated probe

`inspect_probe_chat` accepts the actual incoming `delivery_id` and returns an
`event_context` resolved from the authorized callback outbox, subscription,
publication, and committed delivery. It preserves the different execution
metadata in its ordinary inspection fields so the earlier finding stays visible.
Only HMAC observations and validated synthetic UUIDs enter source logs.

Native PostgreSQL tests cover two original bindings in one execution session,
reversed/repeated reads, unknown IDs, another grant, actor override rejection,
narrowed callback scope, expiration, exhausted lost-response retries, and missing
outbox records.
Context reads leave profile inventory and native inbox state unchanged. All 59
hosted event cases and 48 hosted tools cases pass; two unrelated tools cases skip.
Type checking, touched-file lint, formatting, and adversarial review pass.

On deployed `64af221d`, the existing private OpenAI connection was rescanned.
Both original monitors then passed their actual incoming delivery IDs. Independent
source receipts confirm A resolved A and B resolved B even though both execution
session bindings remained different. The task UI for A reports “Same chat for
every run.” The sanitized evidence is in
[yello-cloud-event-context-probe.json](yello-cloud-event-context-probe.json).

Corrected commit `186e1225` is deployed to the isolated probe, passes all five
GitHub checks, and received a fresh GitHub review with no major issues. Both real
OpenAI event runs on that revision also recover their original bindings; their
independent source receipts and deployment/discovery provenance are retained in
the evidence file. The lost-response correction passes native PostgreSQL and
independent adversarial review.

This fixture still uses one fixed actor. Distinct profile/runtime dispatch,
message writes, refresh/reconnect, forks, and lifecycle behavior need later
acceptance. The result qualifies the record-based mapping, not the entire
per-chat feature. Only the isolated probe was deployed.
