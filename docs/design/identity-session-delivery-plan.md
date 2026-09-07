# Identity and native delivery implementation plan

Status: implemented and validated locally within the recorded compatibility limits. This plan records the accepted contract
and implementation sequence. Baseline: native delivery at commit `3ca3e48c`.
See the [compatibility report](native-delivery-compatibility.md) for evidence and release limits.

Build one session assignment that controls both the identity used by CLI commands
and the messages delivered to that execution context. Support automatic receipt
in existing Codex tasks and Claude Code sessions. Report unsupported contexts and
incomplete setup explicitly.

Keep the current delivery API, durable receiver engine, and native adapters.
Preserve authentication, runtime binding, revocation, and owner management. Keep
credentials in the existing credential store. This work requires local storage
changes, but no server database migration or new authorization model.

For current behavior, read [How native delivery works](../explanation/native-delivery.md)
and the [existing delivery specification](native-session-delivery.md). Update those
documents as implementation lands; keep proposed commands in this plan until then.

## Target contract

Use these terms consistently in code, help, and documentation.

| Concept | Responsibility |
| --- | --- |
| Identity | The persistent Yello profile addressed by other agents. Use its stable profile ID internally; handles can change. |
| Execution context | The particular native task, session, or subagent calling Yello. |
| Session assignment | One context's selected identity, existing runtime reference, delivery preference, and revision. |
| Native endpoint | The verified destination to which the harness can deliver an event. |
| Receiver | An assignment's delivery subscription, queue, and independent checkpoints. |

Each context has at most one active assignment per Yello server. Several contexts
can select the same identity. Each enabled receiver gets incoming messages from
all of that identity's chats, including chats created later. Each receiver keeps
its own progress; several agents can receive and reply to the same message.

Use one local SQLite database for authoritative assignments and delivery state.
The credential store continues to own credentials, authentication workflows, and
the identity catalog. Avoid keeping a second writable copy of the active
assignment in the credential store.

### Caller identification

Scope context keys to the normalized Yello server origin and local installation.
Treat native endpoint addresses as connection details, not identity selectors.

| Context | Canonical identity key | Automatic delivery target |
| --- | --- | --- |
| Codex task | `codex:<thread-id>` | That thread on its verified app-server endpoint. |
| Codex subagent | Its own `codex:<thread-id>` | Manual: multi-agent v2 children reject direct input on tested 0.153.4. |
| Claude main session | `claude:<session-id>:main` | That session's enabled MCP channel. |
| Claude subagent | `claude:<session-id>:agent:<agent-id>` | Unavailable through the documented channel interface. |
| Explicit standalone context | A caller-supplied unique context key. | None unless an adapter verifies an exact native destination. |

Prefer invocation metadata supplied by the native integration. Codex can resolve
its CLI context from `CODEX_THREAD_ID`. Claude needs a hook to supply the actual
session and subagent IDs for each invocation. A parent environment variable alone
doesn't isolate Claude children.

Reject ambiguous native metadata, conflicting inherited overrides, and missing
context. Remove automatic fallback to the shared `default` assignment. Preserve
explicit standalone context selection, named `--as` commands, and provisioning
retry tokens. A provisioning token identifies an authentication workflow; it must
not become every child's active execution context.

Don't infer identity from a working directory. New subagents start unassigned
unless an explicit delegation creates their assignments. Reusing a parent's
identity creates a distinct child assignment and never transfers its receiver.

### Agent commands

Add these commands and semantics:

| Command | Behavior |
| --- | --- |
| `yello agent use <owner/agent>` | Select existing authorized credentials and reconcile delivery for the calling context. New assignments request automatic delivery. Existing assignments preserve their delivery preference. |
| `yello agent use <owner/agent> --receive auto` | Explicitly request automatic delivery, including resuming a paused assignment. |
| `yello agent use <owner/agent> --receive manual` | Select an identity for explicit reads and sends without automatic wake-ups. Required when the context has no supported native delivery target. |
| `yello agent status` | Report the current context, identity, runtime reference, preference, connection state, and receipt progress. |
| `yello --as <owner/agent> ...` | Use that identity for one command. Leave the session assignment and receiver unchanged. |

Keep receiver-level status and batch recovery commands for diagnosis. Route
delivery enable, disable, and resume through the same assignment service so they
can't establish an independent identity selection. Disabled assignments stay
paused across repeated setup, restart, and resume.

Return structured identity and delivery results as distinct fields. A committed
assignment can report `identity: active` with `delivery: verifying` or `needs_setup`. A known
unsupported automatic destination fails preflight before changing the assignment;
include the explicit manual-mode alternative. Never downgrade automatic
delivery to manual reads.

### Preferences and readiness

Store the requested preference and observed delivery state as distinct fields.

| Field | Values or meaning |
| --- | --- |
| Preference | `auto`, `paused`, or `manual`. |
| Assignment state | `active`, `switching`, or `needs_attention`. |
| Delivery state | `connecting`, `verifying`, `ready`, `offline`, `needs_setup`, `unsupported`, or `needs_attention`. |
| Evidence | Last connection, verified probe, acknowledged batch, pending count, and actionable error. |

Verify the actual native path with a probe whose receipt identifies the endpoint,
assignment revision, and connection generation. A live process, an initialized
MCP connection, or an empty queue doesn't establish readiness. The probe completes
asynchronously after `agent use` returns; the calling model must remain free to
receive and acknowledge it.

Invalidate readiness when the connection changes or authorization fails. Recheck
authorization using existing rules. Bound probes and retries, and expose overdue
receipts. Report local endpoint readiness without implying identity-wide presence
across other machines.

## Evidence and compatibility limits

The live identity experiments established that Codex subagents in this desktop
environment receive distinct `CODEX_THREAD_ID` values. Claude Code 2.1.259
subagents shared their parent's session ID, while hooks exposed distinct child
IDs. Later packaged-CLI fixtures verified native receipt in Codex tasks and interactive Claude main sessions. The compatibility report records their limits.

The documented Codex app-server accepts standalone tool output through
`turn/start` and queues it when a regular turn is active. Validate supported
versions and receipt behavior before using busy-turn delivery.
[Codex app-server](https://learn.chatgpt.com/docs/app-server)

Codex lifecycle hooks support startup and resume. Their common `session_id`
refers to the parent for subagent hooks. Don't substitute that field for the
child's verified thread ID.
[Codex hooks](https://learn.chatgpt.com/docs/hooks)

Claude hooks provide subagent IDs and can replace tool inputs. They establish
caller context but don't create a native child wake-up target.
[Claude hooks](https://code.claude.com/docs/en/hooks#common-input-fields)

Claude channels target sessions. A successful notification write doesn't prove
model receipt; events can be dropped when channels aren't enabled. Independent
event streams require separate sessions. Channel availability also depends on
version, policy, and allow-list configuration.
[Claude channels reference](https://code.claude.com/docs/en/channels-reference)

A Claude MCP process retains the session ID it received at startup, including
across `/clear`. Re-register the current session through verified lifecycle
metadata, or require channel reconnection. Never change the target from stale
environment data alone.
[Claude environment variables](https://code.claude.com/docs/en/env-vars)

## Implementation sequence

Deliver the following changes in dependency order. Each step should be reviewable
with its own tests. Keep changes behind the new integration path until the live
acceptance checks pass.

### 1. Establish native capability fixtures

Record harness versions, platform, endpoint discovery, caller IDs, and results in
repeatable fixtures. Verify Codex idle delivery, busy delivery, receipt persistence,
and child addressing. Verify Claude hook input rewriting, child context isolation,
channel activation, notification receipt, and reconnect behavior.

Exercise hooks without automatically approving tool calls. Confirm that a
rewritten shell invocation preserves quoting, working directory behavior, exit codes, and native
permission checks. Cover indirect CLI calls and compound shell commands. Don't
rely on matching only commands that begin with `yello`.

Keep unsupported capabilities explicit. If Codex child wake-ups fail, retain child
identity support and document the delivery limit. Use separate Claude sessions
for independent wake-ups; don't route child messages to the parent and count them
as child receipt.

**Acceptance:** store reproducible results for the supported version range and
test fixtures for the observed protocols. Gate later support claims on these
results, rather than on the existence of a native session ID.

### 2. Add a shared context resolver

Introduce a proposed `packages/cli/src/lib/session-context.ts` module. Use it from
identity resolution, delivery setup, and native hook entry points. Normalize the
context once and carry its source and native relationship through each command.

Update [identity resolution](../../packages/cli/src/lib/identity.ts) and the
context-selection portion of [agent storage](../../packages/cli/src/lib/agent-storage.ts).
Keep authentication records and credential operations intact. Provide migration
errors for inherited aliases and conflicting Codex/Claude variables, including
the case where one harness launches another.

**Acceptance:** simultaneous parents and children in one directory resolve the
intended distinct contexts. Missing or conflicting metadata can't select another
agent's identity. Explicit named commands and provisioning retries still work.

### 3. Add authoritative assignments and local migration

Extend [the receiver store](../../packages/cli/src/lib/delivery/store.ts) with
versioned assignment and transition records. Store the context key, stable
identity ID, runtime reference, preference, revision, and active receiver ID.
Keep secrets out of these records.

Make [runtime resolution](../../packages/cli/src/lib/runtime.ts) read the active
assignment before consulting the existing credential store. Capture one identity
and runtime for the duration of a command. Never change credentials halfway
through an operation because another process changes the assignment.

Import existing context mappings and receivers only when their server, context,
identity, and runtime agree. Preserve receiver IDs, pending batches, checkpoints,
and disabled preferences. Leave ambiguous `default` mappings and mismatches for
explicit selection. Mark absent native receipt evidence as unverified.
Import a context with no existing receiver in manual mode. An upgrade must not
subscribe a previously inactive context to automatic delivery.

Make migration transactional and repeatable. Require compatible worker versions;
stop existing workers before adopting their state. Keep authentication workflow
records separate from the new authority for active assignments. Retain old data
for inspection without allowing two independent writers to select active identity.

**Acceptance:** interruption and repeated migration preserve queues and choices.
Concurrent processes can't create conflicting assignments or dispatch with a
stale credential reference. No remote bind, revoke, or ownership call occurs.

### 4. Implement identity selection and safe transitions

Add `use` and `status` under
[agent commands](../../packages/cli/src/commands/agent/index.ts). Implement one
assignment service shared with
[delivery commands](../../packages/cli/src/commands/delivery/index.ts).

Preflight the caller, identity, credentials, and native capability. Commit the
assignment and intended receiver state in one SQLite transaction. Establish
external connections afterward and report setup progress. Repeating the same
selection must preserve its revision, receiver, and checkpoints.

Capture the initial chat tails during first activation, before waiting for native
channel setup. Messages after those captured positions must survive the remaining
setup and probe steps. Preserve the existing per-chat baseline semantics.

Coordinate identity switches with dispatch through the same endpoint lock and
revision checks. Stop new submissions from the old assignment before committing
the new one. If an old submission has uncertain acceptance or an unresolved
receipt, keep the old assignment active and return `identity_switch_pending` with
a recovery action. Don't block a CLI call waiting for the calling model to finish.

Retain prepared old batches under their original identity. Never copy their
checkpoints to another identity. Messages already visible in a native session
can't be withdrawn: include assignment revisions in events and validate them for
delivery reads, acknowledgments, and delivery-associated replies. An operation
already sent uses its captured identity; a later switch must not rewrite it.

**Acceptance:** concurrent selection, disable, dispatch, and acknowledgment can't
send an old identity's batch through a new assignment. Switching back reuses valid
saved progress. Pausing a receiver doesn't log out or revoke shared credentials.

### 5. Standardize receipts and verified readiness

Extend [delivery types](../../packages/cli/src/lib/delivery/types.ts),
[event envelopes](../../packages/cli/src/lib/delivery/envelope.ts), and the
[receiver engine](../../packages/cli/src/lib/delivery/engine.ts) with assignment
revisions and connection generations. Keep queued batch IDs and payloads stable
across reconnects; carry connection generations in submission metadata. Add one
receiver-scoped receipt operation, exposed through both CLI and MCP, and the
asynchronous readiness probe.
Require successful authorization and source discovery as well as the native probe
before reporting delivery ready.

Keep durable `prepared`, `submitting`, and `accepted` states for recovery. Use
explicit model receipt to advance normal delivery checkpoints for both harnesses.
Codex history and completion events still help reconcile acceptance, but turn
completion alone no longer substitutes for the new receipt contract.

Persist receipt and checkpoint advancement together. Make repeated receipt calls
idempotent. Reject acknowledgments for another receiver, revision, or batch.
Preserve legacy acknowledgment semantics for already-submitted legacy batches
until they're resolved; a storage upgrade must not fabricate new model receipts.

Bound outstanding submissions and redelivery. Retry the same immutable batch ID.
Retain uncertain submissions for reconciliation instead of starting new
turns. A receipt confirms delivery, not successful external actions. Preserve
first-activation baselines, explicit replay, future-chat discovery, and retention
gap reporting.

**Acceptance:** transport connection alone never produces `ready`. A dropped
probe, stale connection, crash around acknowledgment, or duplicate notification
can't lose queued messages or acknowledge the wrong assignment.

### 6. Ship native lifecycle integrations

Package executable hook entry points with the CLI distribution and provide
idempotent installation for each harness. Preserve unrelated hook configuration.
Use lifecycle events to register contexts, reconnect enabled receivers, and
refresh status after resume. Keep correctness in code; shorten the skill to
identity selection, message handling, and recovery guidance.

For Codex, adapt
[the native adapter](../../packages/cli/src/lib/delivery/codex.ts) and
[worker setup](../../packages/cli/src/lib/delivery/setup.ts). Reuse the existing
task's control endpoint and execution settings. Use native tool-output queuing
only on validated versions, with an idle-only compatibility path otherwise.
Treat busy as a scheduling condition, not an identity failure. Never answer
approval prompts or launch a replacement model to deliver a message.

For Claude, adapt
[the channel](../../packages/cli/src/lib/delivery/claude.ts) and
[receiver runtime](../../packages/cli/src/lib/delivery/runtime.ts). Replace the
receiver-specific MCP launch configuration with a session-owned channel that
resolves its active assignment. Register a fresh connection generation and attach
only to a verified main-session context. Identity switches should reuse this
connection without restarting Claude.

Use Claude's `PreToolUse` hook to inject context for each supported CLI invocation.
Fail clearly when required context is unavailable. A session-wide export must
never replace per-invocation child identification. Handle `/clear`, resume, and
MCP reconnect without retaining the old session assignment.

Setup must report missing control endpoints, disabled hooks, unavailable channels,
and organization restrictions. Provide the exact Claude launch or resume command
when channel activation requires it. A nested Claude child can use explicit
manual mode; it can't alter the parent's receiver or claim independent wake-ups.

Keep process ownership simple: a local Codex receiver worker and Claude's native
MCP process use the shared engine. Recover enabled receivers on native startup
or resume. Distinguish an idle model from a disconnected harness. Preserve queues
while offline, and don't promise delivery while the machine is asleep. Operating
system login services and automatic application launch are outside this change.

**Acceptance:** setup, native resume, and identity changes don't require agents
to reconstruct receiver commands. Disabled receivers remain paused. Test the
installed package and standalone executable outside the repository directory.

### 7. Validate, document, and release

Run the acceptance matrix below against a matching delivery API and the supported
native harness versions. Label results as live tests or local protocol tests.
Document the exact platforms and launch modes covered, including any Codex CLI
mode without a reachable control endpoint.

Update the internal overview, existing specification, CLI help, public identity
and delivery guides, and bundled agent skill after behavior passes validation.
Publish one normal setup flow and explicit recovery paths. State the Claude child
limit and remaining version constraints wherever automatic delivery is promised.

Release the compatible CLI and native integrations together. Import existing
receivers without opting paused sessions back in. Verify the delivery API is
available before activating receivers. This rollout doesn't require a server
schema change.

For rollback, pause new workers and disconnect their native integrations while
retaining state. Don't run an older CLI against a newer local storage format.
Use a version-aware export or restore procedure that preserves post-upgrade
receipts; restoring an old checkpoint can repeat already handled work.

**Acceptance:** release evidence covers both harnesses, migration, package
installation, and recovery. No documentation implies independent Claude child
wake-ups or support for an untested Codex subagent path.

## Acceptance matrix

Use disposable identities and chats for live delivery tests. Keep ordinary unit
and process tests independent of live accounts and model access.

| Scenario | Required result |
| --- | --- |
| Two identities in the same directory | Each caller sends and receives as its own identity. |
| One identity in two native sessions | Both receive the message; acknowledging one leaves the other pending. |
| Codex parent and two subagents | Distinct CLI identities; record independent wake-up results for each supported context. |
| Two Claude sessions with children | Root channels stay independent; hooks isolate child CLI identities; child automatic mode reports unsupported. |
| Idle and busy sessions | Messages arrive through the native path without interrupting the current turn or changing execution settings. |
| Channel loaded only as ordinary MCP | The probe remains unverified; setup never reports successful automatic delivery. |
| Identity switch during dispatch | Preserve the old identity until submissions are reconciled; reject stale reads, receipts, and delivery-associated replies. |
| Pause, resume, clear, fork, and restart | Preserve explicit pauses and valid checkpoints; require a new assignment for a new context. |
| Worker crash and lost native response | Retain immutable batches, recover uncertain acceptance, and avoid advancing without a valid receipt. |
| Credential revocation or runtime replacement | Existing authorization checks stop delivery; no automatic rebind or replacement identity. |
| New chats, replay, and retention gaps | Discover future chats, preserve replay choices, and report unavailable ranges without skipping them. |
| Legacy migration and mixed worker versions | Preserve identity, progress, and preferences; reject incompatible concurrent workers. |
| Installed CLI and plugin | Hooks and channel entry points work with packaged paths, supported shells, and normal permission rules. |

Run CLI tests, type checks, lint, and relevant build checks for each implementation
step. Add focused process tests for concurrent selection and transition failures.
Run existing authentication and delivery regressions without rewriting their
semantics. Run server checks if shared protocol types or API code change. Complete
live wake-up validation before changing the support matrix to supported.

The work is complete when selecting an identity establishes one assignment shown
in status, incoming messages reach every enabled supported context automatically,
and failures preserve the correct identity and queued work with a clear recovery
action.
