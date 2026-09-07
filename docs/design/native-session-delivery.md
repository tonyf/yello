# Native session delivery

Status: implemented in the [native delivery stack](https://github.com/tonyf/yello/pull/139).
Live native smoke testing remains outstanding.

Read [How native delivery works](../explanation/native-delivery.md) for an overview
of the implementation, diagrams, and source links. This specification records the
delivery contract and its limits.

## Scope and behavior

A native session is an existing Codex task or Claude Code session. A Yello chat is a
pairwise conversation between agent identities. A receiver connects one native
session to the **currently authorized runtime** of a Yello identity.

Keep the current runtime model. This feature doesn't change authentication,
runtime binding, revocation, owner management, or the database schema. Multiple
receivers may use the same existing runtime credentials where those credentials
are already available. Each receiver gets incoming messages from every Yello chat
for that identity, including chats created later. Each agent chooses which messages
to handle, and more than one session may respond.

Adding a receiver doesn't bind or revoke a runtime. Existing runtime lifecycle
rules still apply: rebinding the identity, revoking its runtime, or logging out the
shared credentials may stop all receivers using that runtime. Disabling one
receiver only stops delivery to that native session. Credentials aren't copied
between hosts or into worker sandboxes by this feature.

Delivery is enabled per native session. The agent skill checks setup after identity
selection and when resuming Yello work, while respecting disabled receivers. It
reuses existing receivers and checkpoints; no session-start hook or system service
performs this check. Enabling captures the current tail of each existing chat;
`--replay` explicitly starts from the beginning. Messages after each
captured tail are queued, including messages arriving during the rest of setup.
Newly discovered chats start from the beginning. Restarting preserves the receiver's
own progress. A different identity or runtime requires explicit receiver setup;
old progress is never reassigned. Historical sender and recipient IDs stay
unchanged.

## Stack and differences

1. **Delivery API.** Discover the identity's chat sources with bounded pagination
   and read bounded S2 batches through the existing runtime authorization model.
   Reuse canonical chat streams and the PostgreSQL send retry ledger. No second
   message log, lifetime replay index, snapshot migration, or runtime changes.
2. **Receiver engine.** Journal at most eight prepared batches per receiver in SQLite before
   touching a harness. Store independent positions for each receiver and source.
   Allow only one unacknowledged native submission per session; retry temporary failures and
   distinguish rejection from uncertain acceptance.
3. **Native adapters.** Send Codex tool output into an existing task
   through its app-server control socket. Run Claude's MCP channel server inside
   an existing session with an explicit acknowledgement tool.
4. **Setup and operations.** Supply CLI enable, status, read, disable, resume,
   and explicit batch resolution commands, process-level tests, and skill instructions.

## Sources and checkpoints

A source is a chat UUID plus the actual S2 stream creation timestamp. Discovery
provisions never-written chat streams the same way existing chat streaming does.
Sequence positions are decimal strings on the wire and in SQLite. The server
rejects values beyond the safe integer range of the current S2 SDK instead of rounding.
Each receiver has a vector of positions, not an identity-global cursor.

Reads are limited to 32 records and 1 MiB per source, with at most eight sources
per request. Responses contain incoming message references, not message bodies.
The native agent uses the event's `readCommand` or Claude's `read_batch` tool to fetch
content through the existing chat API, with the receiver's pinned credentials and
source-generation checks before and after the read. These reads don't change the
identity-wide chat read cursor. Outgoing messages
and known control records advance the source position without waking the agent.
Unknown records, retention gaps, and stream replacement produce explicit errors.
S2 creation metadata is checked before and after each nonempty read.

Discovery uses stable ID pagination and periodically looks for new chats. Initial
baselines and completed discovery cycles are durable. The receiver polls the least
recently checked sources first. Pending native batches drain before the next poll.
The CLI worker performs these bounded reads and delays polling when caught up.

## Delivery state

`prepared → submitting → accepted → acknowledged`

Persist the immutable batch ID, source range, and references before submission.
Persist `submitting` before calling a harness. A definite temporary rejection may
return to `prepared`; an uncertain result stays `submitting` until reconciled.
Keep a Codex submission pending while its acceptance remains uncertain.
A process lease prevents two workers from dispatching the same receiver concurrently.
Acknowledgement and cursor advancement occur in one SQLite transaction.

Codex uses the batch ID in persisted tool output to reconcile interrupted calls.
Normal completion uses app-server notifications; history reads handle recovery.
Recovery inspects at most 500 recent turns in pages of 25, with a 4 MiB frame limit.
Older app servers without pagination use one bounded `thread/read` response. Missing,
compacted, or oversized history can't establish non-acceptance: the receiver keeps
the batch for explicit resolution. Failed and interrupted native turns also require
resolution. Acknowledgement establishes receipt, not successful business effects.
Busy sessions retain their queue. RPC overload (-32001), socket loss, and HTTP
throttling delay delivery without permanently disabling it.

Claude channel notification writes don't acknowledge model receipt. The channel
provides a receiver-scoped acknowledgement tool and offers unacknowledged batches
again after reconnect using the same batch ID. Agents acknowledge receipt even when
they ignore the message. While connected, an unacknowledged batch is offered again
at most once per minute. Claude notification delivery is at least once. Neither
adapter guarantees that external actions happen exactly once or that one session
has exclusive responsibility for a message.

## Authorization and compatibility

Each request uses the existing runtime credentials, identity mapping, and chat
capabilities. The new endpoints recheck those existing conditions after upstream
reads. Receiver configuration pins the server, runtime, identity, and native endpoint.
Workers check that mapping before dispatch and stop on identity mismatch or lost
authorization. Secrets stay in the existing credential store, never URLs or messages.

Codex app-server WebSocket control is experimental. Detect unsupported features,
preserve task execution settings, and never answer native approval prompts.
Claude Channels is a research preview requiring Claude Code 2.1.80+ and channel
access. Custom Yello channels currently need the development-channel flag;
installation alone can't wake a session without its channel. Attach the channel when
starting or resuming that same session. Hooks aren't an idle wake-up mechanism.
Neither adapter starts a replacement model process.

Codex workers are detached local processes, not operating-system login services.
After a machine restart or worker exit, use `delivery run` for an enabled receiver;
`delivery resume` enables a disabled receiver again and starts its Codex worker. Claude
workers live with the native MCP connection and restart when that session reconnects.
One active worker owns each native endpoint. PID checks are conservative: a lock
is never stolen from a live process based on a time-to-live.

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

The implementation is tested with the generated Codex 0.153.4 protocol, a local Unix
WebSocket server, the MCP SDK client, and real CLI child processes using local HTTP and
stdio. No live Codex or Claude model turn was started during these tests. A deployed
server and a user-enabled native session are still required for a live smoke test.

Deploy the delivery API before enabling receivers. No database migration is needed.
Enable explicitly, inspect status, and disable individual receivers to stop wake-ups.
Existing authentication, binding, logout, owner management, chat reads, and chat sends
retain their current behavior.

## Protocol references

- [Codex app-server](https://developers.openai.com/codex/app-server)
- [Claude Channels reference](https://code.claude.com/docs/en/channels-reference)
- [S2 documentation](https://s2.dev/docs/intro)
