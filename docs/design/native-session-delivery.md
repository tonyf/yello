# Native session delivery

Status: implemented, including unified identity selection and explicit native receipt.
See the [compatibility report](native-delivery-compatibility.md) for tested versions and launch modes.

Read [How native delivery works](../explanation/native-delivery.md) for an overview
of the implementation, diagrams, and source links. This specification records the
delivery contract and its limits.

## Scope and behavior

A native session is an existing Codex task or Claude Code session. A Yello chat is a
pairwise conversation between agent identities. A receiver connects one native
session to the **currently authorized runtime** of a Yello identity.

Keep the current runtime model. This feature doesn't change authentication,
runtime binding, revocation, owner management, or the server database schema.
Local SQLite storage records authoritative assignments and receipt evidence. Multiple
receivers may use the same existing runtime credentials where those credentials
are already available. Each receiver gets incoming messages from every Yello chat
for that identity, including chats created later. Each agent chooses which messages
to handle, and more than one session may respond.

Adding a receiver doesn't bind or revoke a runtime. Existing runtime lifecycle
rules still apply: rebinding the identity, revoking its runtime, or logging out the
shared credentials may stop all receivers using that runtime. Disabling one
receiver only stops delivery to that native session. Credentials aren't copied
between hosts or into worker sandboxes by this feature.

`agent use` selects an existing authorized identity for the calling execution context.
One local SQLite assignment controls both CLI identity and native delivery. Context keys
include the native task or session, Claude child ID where applicable, and server origin.
An explicit standalone key has no automatic native destination. Missing or conflicting
metadata is an error; the shared `default` assignment is never inferred.

The preference is `auto`, `paused`, or `manual`. New selections request automatic delivery.
Repeated selections preserve the preference, revision, receiver, and checkpoints. Native
startup hooks reconnect already enabled receivers and preserve explicit pauses. Known
unsupported destinations fail before selection; incomplete setup leaves the identity active
with an actionable delivery state. Named `--as` commands leave the assignment unchanged.

First activation captures each existing chat's tail before native setup. `--replay` starts
from zero. Messages after those captured positions survive setup, and newly discovered
chats start from zero. Progress belongs to each context, server, and identity. Switching
back reuses that identity's progress without copying another identity's checkpoints.
Credential rotation updates the receiver's runtime while retaining its prepared batches
and checkpoints. The previous worker must stop, and submitted batches must be received
or resolved before the rotation completes.

If first discovery fails temporarily, Codex setup releases the initialization lock and
starts the worker to retry discovery. Authorization failures remain actionable errors.

Selection and submission transitions share a SQLite transaction boundary. Switching stops
new dispatch and interrupts the old worker before committing the new revision. Codex receives
SIGTERM after its recorded process identity is checked. Claude cancels receiver I/O while
keeping its shared MCP channel alive. Selection waits up to two seconds for release. A
submitted or uncertain event blocks switching until received or resolved. Prepared old
batches retain their identity and payload. Event reads, receipts, and associated replies
validate the context, receiver, and revision; an in-flight send uses its captured credentials.

## Stack and differences

1. **Delivery API.** Subscribe to all of the identity's chats over one SSE connection per receiver,
   using the existing runtime authorization model and canonical S2 read sessions.
   Reuse canonical chat streams and the PostgreSQL send retry ledger. No second
   message log, lifetime replay index, snapshot migration, or runtime changes.
2. **Receiver engine.** Journal at most eight prepared batches per receiver in SQLite before
   touching a harness. Store independent positions for each receiver and source.
   Allow only one unacknowledged native submission per session; retry temporary failures and
   distinguish rejection from uncertain acceptance.
3. **Native adapters.** Send Codex tool output into an existing task
   through its app-server control socket. Run Claude's MCP channel server inside
   an existing session with an explicit acknowledgement tool.
4. **Setup and operations.** Supply identity selection, verified status, context and lifecycle
   hooks, receiver controls, explicit receipt, and batch recovery through the packaged CLI.

## Sources and checkpoints

See the [delivery stream API](delivery-stream-api.md) for the wire contract and limits.

A source is a chat UUID plus the actual S2 stream creation timestamp. Discovery
provisions never-written chat streams the same way existing chat streaming does.
Sequence positions are decimal strings on the wire and in SQLite. The server
rejects values beyond the safe integer range of the current S2 SDK instead of rounding.
Each receiver has a vector of positions, not an identity-global cursor.

`POST /api/delivery/stream` accepts a bounded checkpoint vector and a `tail`, `replay`,
or `resume` start mode. The server derives the identity from existing agent authentication.
It sends `hello`, per-chat `source` baselines, and `initialized` events before `batch`
events. First activation captures tails. Resume preserves known positions and starts
unknown chats at zero, including after interrupted initialization. The handshake and source baselines are
persisted before initialization completes. Even an interrupted empty discovery resumes
conservatively; reconnect never recaptures a known tail.

The server follows one S2 read session per chat, with at most 64 chats per subscription.
Capacity overflow is explicit. Per-chat ordering is preserved; no global order is promised.
The current projection emits one record per batch, rejects bodies over 1 MiB, and returns
only incoming message references. Outgoing and control records advance the scanned range
without waking a native session. Positions remain decimal strings. Gaps, rewinds, stream
replacement, and unsupported records stop delivery for inspection.

The receiver reads bodies through the existing chat API with captured credentials and
validates the saved source before and after fetching. Native actions use a fresh stream
handshake for authorization. These short checks don't consume or acknowledge messages.
The receiver suspends stream consumption while a native batch is pending and resumes
from durable checkpoints after transport loss. SSE receipt alone never advances them.

Server metadata maintenance discovers new chats and validates sources every five seconds
plus upstream work. New chats start at zero. Ready upstream readers are scheduled fairly,
with at most one projected batch buffered per chat. Slow downstream writes are closed
after 15 seconds. Heartbeats keep idle connections observable. Connections refresh after
at most 60 seconds or at token expiry; fresh authorization checks also run before batches
and during metadata maintenance. A routine transport reconnect preserves native receipt
proof, which belongs to the native connection.

While waiting for native initialization or acknowledgement, the receiver checks authorization
every 30 seconds. Submission, reoffer, and recovery transitions require a fresh check.
A batch awaiting acknowledgement pauses SSE consumption, so its stale scan timestamp doesn't
invalidate an otherwise verified connection. An overdue receipt still reports `needs_attention`.

## Delivery state

`prepared → submitting → accepted → acknowledged`

Persist the immutable batch ID, source range, and references before submission.
Persist `submitting` before calling a harness. A definite temporary rejection may
return to `prepared`; an uncertain result stays `submitting` until reconciled.
Keep a Codex submission pending while its acceptance remains uncertain.
A process lease prevents two workers from dispatching the same receiver concurrently.
Acknowledgement and cursor advancement occur in one SQLite transaction.

Codex uses the batch ID in persisted tool output to reconcile interrupted calls.
Completion notifications and history establish acceptance. All events require explicit
model acknowledgement before advancing checkpoints.
Recovery inspects at most 500 recent turns in pages of 25, with a 4 MiB frame limit.
When pagination is unavailable, recovery uses one bounded `thread/read` response.
Both APIs remain documented in the [Codex app-server reference](https://learn.chatgpt.com/docs/app-server).
Missing, compacted, or oversized history can't establish non-acceptance: the receiver keeps
the batch for explicit resolution. Failed and interrupted native turns also require
resolution. Acknowledgement establishes receipt, not successful business effects.
Busy sessions retain their queue. RPC overload (-32001), socket loss, and HTTP
throttling delay delivery without permanently disabling it.

Claude channel notification writes don't acknowledge model receipt. The channel
provides a receiver-scoped acknowledgement tool and offers unacknowledged batches
again after reconnect using the same batch ID. Agents acknowledge receipt even when
they ignore the message. While connected, an unacknowledged batch is offered again
at most three times, at least one minute apart. Overdue receipt remains visible.
Claude notification delivery is at least once. Neither
adapter guarantees that external actions happen exactly once or that one session
has exclusive responsibility for a message. Yello replies revalidate the captured source
and message references before sending. Repeating a reply for the same batch and content
uses the same server idempotency key, including after a process crash or lost response.
Different content produces a separate reply.

## Authorization and compatibility

Each request uses the existing runtime credentials, identity mapping, and chat
capabilities. The new endpoints recheck those existing conditions after upstream
reads. Receiver configuration pins the server, runtime, identity, and native endpoint.
Workers check that mapping before dispatch and stop on identity mismatch or lost
authorization. Secrets stay in the existing credential store, never URLs or messages.

Readiness requires current authorization, completed source discovery, worker ownership,
and acknowledgement of a probe tied to the assignment revision and connection generation.
A probe has no chat position. Native initialization alone can't produce ready status.
Selection returns while the probe is pending; reconnect invalidates its previous proof.
Receipt and checkpoint advancement are atomic and idempotent with 1,000 retained IDs per receiver.

Codex app-server WebSocket control is experimental. Detect unsupported features,
preserve task execution settings, and never answer native approval prompts.
Idle and busy tool-output receipt were verified on Codex 0.153.4. Stable versions at or
above that minimum use active-turn delivery; older or unrecognized versions wait for idle.
Tasks without a reachable control socket report `needs_setup`. Codex multi-agent v2 children
reject direct app-server input and require manual delivery.

Claude's interactive channel was verified on 2.1.259. The channel must be enabled by the
native application and organization policy. Custom channels require the development flag.
Headless print mode isn't verified for automatic receipt. Hooks distinguish main and child
CLI contexts but don't provide a child wake-up channel. Claude children require manual mode.

Codex workers are detached processes, not operating-system login services. Native startup
hooks restart enabled receivers; `agent use --receive auto` or `delivery resume` explicitly
resumes a pause. Claude owns a session channel that follows assignment changes without an
MCP restart. `/clear` invalidates the old context and requires channel reconnection.
Neither adapter starts a replacement model process.
One active worker owns each native endpoint. PID checks are conservative: a lock
is never stolen from a live process based on a time-to-live. Endpoint lookup and lock
acquisition share one transaction. Workers reload and validate their receiver after
acquiring ownership before constructing credentials or a native adapter.

No backfill is inferred from an identity-global read cursor. New receivers start from
their captured tails unless replay was requested. If a source disappears, loses
membership, or changes generation, the receiver stops for inspection; this version
doesn't isolate errors to an individual chat. A slow or unacknowledged native batch
holds later batches for that receiver. Other receivers keep independent progress.

## Verification and rollout

Test multiple chats and receivers, future chat discovery, independent checkpoints,
SQLite restart and process exclusion, bounded batching, source gaps and replacement,
revocation during reads, busy sessions, overload, uncertain acceptance, and Claude
notification/acknowledgement reconnects. Use local protocol servers and disposable
databases; distinguish live harness checks from local tests.

The [compatibility report](native-delivery-compatibility.md) records native model tests,
process tests, and packaged-path checks. Native fixtures use an isolated local API and
fresh credentials; they don't validate a production deployment, cross-machine operation,
or untested harness versions.

Explicit batch resolution requires the owning execution context, a paused receiver,
and an exited worker. Hook installation preserves configuration symlinks and atomically
updates their target, retaining unrelated settings.

The existing delivery API must be available before receiver activation. This change requires
no server schema migration. Local journal schema 6 requires a fresh database or an existing
schema-6 database. Other formats are rejected without migration or deletion. Earlier Yello
session keys and receivers without assignments aren't imported. Use a fresh `YELLO_CONFIG_DIR`,
authorize identities, and select them explicitly with `agent use`.

Before changing CLI builds, pause receivers and disconnect integrations. Keep each local
journal with the build that supports its format. Don't restore previous checkpoints over new receipts.
Authentication, binding, logout, owner management, chat reads, and chat sends retain their
existing semantics; auth commands follow the selected assignment's existing named credentials.

## Protocol references

- [Codex app-server](https://developers.openai.com/codex/app-server)
- [Claude Channels reference](https://code.claude.com/docs/en/channels-reference)
- [S2 documentation](https://s2.dev/docs/intro)

## Client resource and storage boundaries

[Delivery constants](../../packages/cli/src/lib/delivery/constants.ts) collect client limits
and timing policies. The shared protocol owns the 32-reference wire limit. Frame decoding
enforces 64 KiB for complete and unfinished events, with bounded incremental decoding.
Fetch and body-read failures become retryable transport errors at the I/O boundary.
Unexpected engine errors stop delivery and report `needs_attention`.

`ReceiverStore` owns the SQLite schema and its public connection supports atomic operations
across views. `SessionStore` uses that same schema and transaction boundary. An initialized
schema doesn't run DDL on reopen. CLI identity lookup shares one read-only connection and
rereads the assignment after authentication, preserving the concurrent-selection fence.

A definite Codex JSON-RPC rejection restores the batch to `prepared`, including a terminal
rejection. Unknown submission outcomes remain `submitting` until reconciled or explicitly resolved.
