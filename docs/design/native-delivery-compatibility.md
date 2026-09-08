# Native delivery compatibility report

Validation date: September 8, 2026. Scope: the local session assignment implementation
following baseline `3ca3e48c`. These results cover a development build; no package
has been published or deployed.

This reference records observed capabilities and release limits. For the design,
read [the implementation plan](identity-session-delivery-plan.md). For setup and
recovery, read [the native delivery guide](../../packages/docs/content/docs/guides/chats/receive-in-native-sessions.mdx).

## Native results

Tests use the compiled CLI outside the repository, generated local credentials,
and a local delivery API. Native harnesses use the developer's existing model
access. No test sends a message through a person's Yello account.

| Harness and platform | Result | Evidence |
| --- | --- | --- |
| Codex 0.153.4, macOS, existing task on a disposable app-server Unix socket | Passed | The model acknowledged a readiness probe and a chat batch through the installed CLI. Status became `ready`. |
| Codex 0.153.4, active turn | Passed | A second batch was accepted into the existing turn during a 10-second shell call. Its receipt used that turn ID. The model explicitly acknowledged the batch afterward. |
| Codex 0.153.4, parent and two native subagents in one directory | Passed with child delivery limit | The parent selected one identity and both children selected another through distinct context keys. Installed lifecycle hooks registered the children. Native input requests to each child were rejected with `canAcceptDirectInput: false`. |
| Codex 0.153.4, trusted Bash context hook | Passed | The installed hook rewrote a shell invocation. The native read-only sandbox still rejected its attempted write, and the destination file remained absent. |
| Claude Code 2.1.259, macOS, interactive terminal with development channel enabled | Passed | Native channel events woke the idle session. The model acknowledged a probe and read and acknowledged a chat batch through MCP tools. No user turn was submitted. |
| Claude Code 2.1.259, two interactive main sessions | Passed | Both main sessions reached `ready`. The first acknowledged a chat message while its paused peer retained position zero. Resuming the peer delivered and acknowledged the same message through its own native channel. |
| Claude Code 2.1.259, parent and two native Agent children in one directory | Passed | Real hooks supplied distinct child IDs under the shared native session ID. Parent and child CLI commands resolved their own selected identities. Children used explicit manual mode. |
| Claude Code 2.1.259, Bash context hook and native permission denial | Passed | Hook rewriting retained the tool input. Claude's native policy denied the fixture Bash write; no file was created. The hook returned no permission decision. |
| Claude Code 2.1.259, headless run with MCP connected | Unverified receipt | The MCP transport connected, but the model didn't acknowledge the channel probe. Status never became `ready`. This launch mode isn't covered by the automatic delivery support claim. |

Codex busy-turn delivery uses `0.153.4` as its minimum stable version. Newer stable
versions use the same protocol path; older or unrecognized versions wait for idle.
Real-model validation currently covers `0.153.4`, with version-comparison tests covering upgrades. A task ID alone doesn't establish a reachable
app-server endpoint. Codex multi-agent v2 children and Claude Agent children
require `--receive manual`; their identities remain independent.

Claude channels require native activation and may be restricted by organization
policy. The tested interactive command uses
`--dangerously-load-development-channels server:yello`. Windows native hooks,
other harness versions, and other launch modes haven't been validated.

Codex discovers project hooks only in a trusted project. The fixture also records
trust for the three exact installed hook hashes before starting a task, then
removes those entries. The normal installer asks the operator to review and trust
hooks in `/hooks`; it doesn't change hook trust or native execution permissions.
[Codex hook trust](https://learn.chatgpt.com/docs/hooks)

## Local protocol and process coverage

The CLI suite passed **243 tests**, with **three live-server tests skipped** and
**1,077 assertions**. These tests don't require model access. The following
results are local tests, distinct from the native model runs above.

| Area | Verified behavior |
| --- | --- |
| Context resolution | Missing and conflicting native metadata fail clearly. Codex uses the execution-time child ID. Claude requires per-invocation main or child metadata. Explicit named commands don't change a receiver's destination. |
| Assignment authority | Concurrent CLI selection yields one SQLite assignment. Commands capture one runtime. Stale JSON selection can't override an active assignment. |
| Fan-out | Separate MCP processes using one identity keep independent subscriptions, pending work, receipts, and checkpoints. Pausing one doesn't stop the other. |
| Identity changes | Active or uncertain submissions prevent a premature switch. Revision checks reject stale reads and acknowledgements. A Claude main session reuses its MCP connection after selection changes. |
| Native lifecycle | New connection generations require new probes. Pauses survive repeated setup. A changed Claude session invalidates the old channel until reconnection. |
| Receipt recovery | RPC acceptance and turn completion don't advance assigned-receiver checkpoints. Explicit receipts do. Early acknowledgements and reconciliation races can't resurrect pending work or stale error status. |
| Authentication | Current assignment credentials govern login, logout, authorization failure, and delivery. Existing revocation and runtime binding semantics remain intact. |
| Storage formats | The initial build tested migration. That support was removed on September 8; see the current storage contract below. |
| Source recovery | Existing tests cover new chat discovery, replay, retention gaps, immutable batches, lost native responses, and worker recovery. |
| Hook shell behavior | Compound commands, quoting, indirect shell calls, working directory, extra tool fields, and exit status survive context rewriting. Installation preserves unrelated settings and is repeatable. |

CLI lint, TypeScript checks, standalone compilation, `npm` bundle compilation, and
the documentation build passed. Both package formats passed installed hook checks
outside the repository, including paths with spaces, repeatable installation,
child context, working directory, exit status, command help, and the bundled skill.

## Repeat the native checks

Run from `packages/cli` after building the standalone executable:

```sh
bun run build
YELLO_RUN_NATIVE_E2E=1 bun run e2e/native-codex.ts
YELLO_RUN_NATIVE_E2E=1 bun run e2e/native-codex.ts --children-only
YELLO_RUN_NATIVE_E2E=1 bun run e2e/native-claude.ts --fanout
YELLO_RUN_NATIVE_E2E=1 bun run e2e/native-claude-hooks.ts
```

The environment flag explicitly enables model-backed fixtures. Codex also offers
`--hooks-only` for discovery and trust diagnostics without a model turn, and
`--permissions-only` for the sandbox check. Claude without `--fanout` checks one
interactive session.

Each runner prints a temporary report path and exits unsuccessfully if an assertion
fails. Reports contain local native IDs and diagnostic output; keep raw reports
out of source control. The committed table contains only sanitized findings.
Runners stop their own harness and receiver processes. Codex removes only its
temporary project and hook trust entries; Claude may retain trust for its generated
empty test directory.

The local API isolates native transport behavior. It doesn't replace the
separate PostgreSQL, Redis, S2, authentication, and HTTP end-to-end suite. Run
`bun run test:e2e` with that suite's required services before publishing a release.
The original native validation didn't run that suite. The delivery stream
validation below now includes it.

## Delivery stream update

The delivery transport now uses an independent SSE subscription per receiver.
Server tests cover multiplexing, resumed positions, new-chat discovery, stream
replacement, authorization, and bounded reader scheduling. CLI process tests cover
native receipt and two-session fan-out through a live local SSE fixture, including
the compiled binary.

The full live-server workflow passed with **550 assertions** using PostgreSQL 17,
Redis, and **s2-lite from S2 CLI 0.42.7**. Delivery checks use approved runtime
credentials, the production server, and the production SSE client. They verify
incoming references without bodies, no sender echo, independent subscriptions for
one runtime, tail initialization, replay, resume after disconnection, and rejection
of stale generations and positions beyond the tail. CI runs these checks through
its existing live-server job.

The same run caught a logout error: a session with removed credentials reported
an identity mismatch, and repeated logout failed. The fix reports logged-out
status and makes repeated logout a no-op while retaining the assignment that
prevents fallback to another identity's stale credentials. The CLI regression suite
passed **247 tests** with **1,097 assertions**; its three opt-in live-server entries
are skipped during that ordinary run and exercised separately as described above.
CLI type checks, lint, and the standalone build also passed.

For local concurrent subscription tests, use an external disposable PostgreSQL
database as described in the [CLI development instructions](../../packages/cli/README.md#live-server-tests).
The embedded database's socket adapter can produce prepared-statement parameter
errors across concurrent connections. CI already uses PostgreSQL.

The original native results above predate SSE. The manual validation below repeats
the main-session delivery paths against the full local stack. Child-session and
sandbox checks retain their earlier results.

## Manual Portless validation

On September 7, 2026, stack tip `da047d71` passed a manual local end-to-end check on
macOS 26.6.2. The server and web app ran behind Portless 0.15.5 over HTTPS, with
PostgreSQL 17, Redis, and s2-lite 0.42.7. CLI and native processes used the local CA through `NODE_EXTRA_CA_CERTS`;
their certificate validation remained enabled.

Two disposable local accounts approved real CLI runtimes, approved a connection,
and created a chat through the production API. Native sessions used the compiled
CLI, installed hooks, and those runtime credentials. The native runners used the
live Portless server in place of their local API fixture. No message transport
was mocked. Yello conversations used only disposable local accounts; native inference used
the existing model access.

| Path | Result |
| --- | --- |
| Web and API routing | The web app rendered in the browser. An authenticated request through the web proxy reached the API and returned the correct account. |
| Codex 0.153.4, idle | The native session verified its probe, read an incoming message, sent the authorized reply, and acknowledged receipt. |
| Codex 0.153.4, active turn | A second message entered the existing turn during a 10-second shell call. Its receipt matched that turn ID; the model replied and acknowledged it. |
| Sender filtering | The chat contained two incoming messages and two Codex replies. The receiver recorded only two message receipts, plus its probe, and advanced through all four positions. Outgoing replies didn't become new native deliveries. |
| Claude Code 2.1.259, interactive channel | Both main sessions verified readiness. An incoming SSE event woke the active session without a user turn; it read and acknowledged the message. |
| Claude pause and resume | The paused peer kept its earlier checkpoint while the first session acknowledged. Resuming the peer established readiness and delivered the same message. Both sessions ended ready with no pending batches. |

This run required no application changes. Native sessions and disposable test
services were stopped afterward. These results don't expand support to native
children, headless Claude, other harness versions, or other platforms.

## Current storage contract

On September 8, compatibility with prior Yello storage formats was removed. Schema 6
requires assigned receivers. Earlier schemas are rejected without migration or deletion.
Prior Claude session keys and harness-only credential keys aren't imported. Every
message and probe requires explicit acknowledgement; adapters can't advance checkpoints
from turn completion. Credential metadata refresh uses assignment revisions rather
than timestamps as a replacement check.

The full CLI suite passed 308 PR tests, with three opt-in entries skipped. Typecheck,
lint, npm bundle compilation, and standalone compilation passed. A Linux run passed
99 delivery and session store tests. The final retained history fallback passed all
24 native adapter tests on both macOS and Linux. Native model and live-server checks
above weren't rerun for this cleanup.

The Codex history fallback remains supported. The [current app-server docs](https://learn.chatgpt.com/docs/app-server)
document both `thread/turns/list` and `thread/read` with `includeTurns`. The schema generated
from Codex 0.153.4 marks full-history hydration deprecated specifically for paginated
threads. This doesn't establish that full-history reads are obsolete for every thread.
Recovery therefore retains the bounded fallback, and focused tests verify that it
establishes acceptance without acknowledging the event.

## September 8 review fixes

Credential rotation now preserves the same identity's prepared batches and checkpoints.
Reply retries use a stable key across processes, and replies validate the captured source
and message references before sending. Temporary first-discovery failures start the
Codex worker's retry loop; authorization failures don't start a retrying worker.

After the first three fixes, the full CLI suite passed 313 PR tests with three opt-in
entries skipped. After the first-discovery fix, all 55 affected workflow tests passed
with 349 assertions. Typecheck, lint, npm compilation, and standalone compilation passed.
Five compiled-process tests also passed before the first-discovery fix. These results
use local fixtures; the live-model and live-server runs above weren't repeated.


## Final candidate validation

Candidate `9a76b7de` adds owning-context validation to explicit batch resolution,
loads worker credentials and endpoints after acquiring the receiver lock, and preserves
symlinked native configuration files. Targeted regressions cover sibling and absent
contexts, credential and endpoint rotation at worker startup, and configuration
symlinks, chains, and cycles. No further feature or compatibility changes were added.

The full CLI suite passed 321 PR tests with three opt-in entries skipped. Typecheck,
lint, npm compilation, and standalone compilation passed. The native checks below use
that compiled candidate, fresh local credentials, and a loopback delivery API.

Claude Code 2.1.259 passed idle receipt, four model-issued replies, explicit acknowledgements,
independent checkpoints, pause/resume catch-up, and reconnection after resuming the
same session. Reconnection required a new readiness generation.

Codex 0.153.4 passed idle and active-turn receipt, three model-issued replies, explicit
acknowledgements, pause/resume catch-up, and a fresh readiness generation after worker
reconnection. The existing native sandbox-denial check also passed with hook rewriting
observed. The first validation attempt used `agent use` without an explicit resume,
which preserved the pause as designed. The corrected test uses `delivery resume` and
passed without further product-code changes.

These runs validate the current native integration against a local fixture. Earlier
Portless and live-server evidence remains separate; this is not a production deployment test.

## Receiver hardening validation — September 8, 2026

Candidate `c2274b06` passed 351 PR CLI tests, with three opt-in entries skipped, plus
28 server delivery tests. Typechecks, CLI lint, the standalone build, and the npm build
passed. Rebasing onto the latest main changed three onboarding documentation files;
the tested implementation stayed identical. CI caught an inherited spelling failure in
that onboarding prose; replacing “walkthrough” with “setup” cleared the local prose gate.

| Boundary | Verified behavior |
| --- | --- |
| Authorization cadence | An hour awaiting acknowledgement performs 120 periodic handshakes. New submissions and reoffers still authorize freshly. |
| Definite rejection and unexpected errors | Terminal Codex RPC rejection restores `prepared`; unknown outcomes retain submission evidence. An engine `TypeError` stops dispatch. Fetch and body-read errors retry. |
| Process cancellation | Real Codex workers stop during blocked initialize, list, and read RPCs. A paused Claude receiver cancels a blocked HTTP handshake while its MCP channel remains available and resumes delivery. |
| Assignment storage | Reopening an initialized database doesn't wait for a concurrent writer. A shared read-only assignment connection observes subsequent committed revisions. |
| Pending status | An acknowledged native connection stays ready while a pending batch pauses stream consumption. An overdue receipt still needs attention. |
| Stream bounds | Complete and unfinished oversized frames fail; coalesced valid frames and split maximum-size delimiters pass. |
| Version policy | Stable Codex versions from 0.153.4 onward use active-turn delivery. Older, unknown, and prerelease versions fall back to idle. Later stable versions have protocol tests, not real-model validation. |

The compiled Codex 0.153.4 run passed probe receipt, idle and active-turn delivery, three
model-issued replies, pause/resume catch-up, and the native sandbox denial check.
Two Claude Code 2.1.259 sessions passed independent receipts, four model-issued replies,
pause/resume, and explicit session reconnect with a new verified generation.

A separate native Claude permission run first reproduced the original regression:
`Bash(git status:*)` failed after hook rewriting. The updated installer adds only:

- `Bash(export CLAUDE_CODE_SESSION_ID=*)`
- `Bash(export YELLO_NATIVE_CONTEXT=*)`
- `Bash(unset CODEX_THREAD_ID YELLO_AGENT_SESSION)`

After installation, the native test passed `git status` and a fixture command allowed by
an explicit prefix rule. An explicit deny rule still blocked that same fixture command
with a different argument, and an unapproved write remained blocked. The hook continues
to omit `permissionDecision`; it doesn't grant blanket Bash approval.
[Claude permission matching](https://code.claude.com/docs/en/permissions#bash)

Current [Claude environment documentation](https://code.claude.com/docs/en/env-vars)
lists `CLAUDE_CODE_SESSION_ID` for Bash, hooks, and stdio MCP servers. Its value in an MCP
process remains tied to startup, so `/clear` still requires reconnecting the channel.
The channel now reports that it must be started by Claude Code when that value is missing.
