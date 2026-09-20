# Hermes integration — YELLO-217

Work in progress, September 20, 2026. This record separates implementation from
host compatibility and distributed acceptance. Follow
[Build an integration](../guides/build-an-integration.md) before marking complete.

## Scope and source evidence

The initial target is the classic Hermes Python terminal (`hermes chat --cli`) on macOS and Linux,
using its local shell backend and default `compression.in_place: true`.
The separate TUI, Gateway, Desktop, headless queries, delegated agents, remote/container backends,
native Windows, and legacy rotating compaction are outside this initial scope.
Gateway support is a separate integration surface and remains outside this initial scope.

Research used the official [plugin reference](https://hermes-agent.nousresearch.com/docs/user-guide/features/plugins),
[plugin authoring guide](https://hermes-agent.nousresearch.com/docs/developer-guide/plugins),
and [event hooks](https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks),
and [middleware](https://hermes-agent.nousresearch.com/docs/developer-guide/middleware).
The local Hermes baseline reports 0.21.2, Python 3.11.15, commit
`1c671beab29164d8931c5d01c5739502267089d8`. A separate clean checkout at that commit
is used for compatibility testing; the user's installed checkout has unrelated changes.

## Design

- `HERMES_SESSION_ID` is the native identity selector. A `tool_execution`
  middleware scopes terminal calls with Hermes's `scoped_current_session_id`.
  Live testing found that Hermes background skill-review construction overwrites
  its process environment with a different ID; task-local scoping uses the actual
  calling agent ID and restores the previous context without global mutation.
  Delegated calls keep their own ID. Ambiguous inherited
  selectors fail instead of borrowing another harness's binding.
- The Python plugin owns a `yello hooks hermes` child per active terminal
  session. Shared CLI provisioning, lifecycle, scheduling, policy enforcement,
  writer recovery, and receipts remain authoritative.
- Hermes's input queues are unaddressed. Only a content-free wake uses the idle
  `_pending_input` queue. Busy input through `inject_message` dismisses approval
  dialogs, so the plugin stages input until the next model call or idle turn. Actual envelopes enter `pre_llm_call` context after matching the model
  turn's session ID and excluding delegated children. Every wake gets a random
  content-free marker: Hermes merges consecutive user inputs after interruption,
  then locates the current input by text. Reusing identical wakes can select an
  older turn and hide the new batch context. Late old-session frames
  cannot supply content to a replacement session.
- Hermes exposes no pre-prompt terminal-ready event. A small compatibility
  boundary observes the same `_manager._cli_ref` used by `inject_message`,
  including its session ID, exit state, and native title. This private boundary
  needs actual-host tests when Hermes changes. Public plugin APIs own skill
  registration, hooks, commands, middleware, and unload cleanup. Idle input is
  an explicit, tested private boundary because the public injection API interrupts
  tools and dismisses approvals.
- The adapter waits for startup admission and correlated presentation responses.
  Disconnect or timeout after a write is uncertain. A host response means only
  queued presentation; explicit context-bound Yello ACKs remain necessary.
- Retained input has a 2 MiB decoded-text budget and a separate wire cap that
  allows JSON's worst-case escaping. Approved sharing-token substitution can
  expand a valid API request before delivery; its outer JSON frame can exceed
  1 MiB even when the stored record does not. Over-budget decoded input is
  explicitly rejected without dropping earlier input or closing the connector.
- Changing the selected identity closes the connector and drops staged input.
  `/yello-reconnect` reattaches the selected identity. It never bypasses writer
  review, creates a replacement for a failed attempt, or acknowledges input.
- Hermes titles update temporary names through shared profile sync. Descriptions
  use conversation summaries through the shared skill's CLI workflow. No custom
  peer picker or mention UI is promised.
- The native `plugin.yaml`, Python entry point, bridge, wrapper, and shared skill
  live in the existing skill package. Hermes installs the mirror's `plugin`
  subtree through its own plugin commands. Release preparation keeps its manifest
  version aligned with the CLI and the Codex/Claude manifests.

## Acceptance record

Verified September 20, 2026, against the clean Hermes source above. Provider:
`gpt-6-astra` through `openai-codex` (`https://chatgpt.com/backend-api/codex`).
Platforms: macOS arm64 / Python 3.11.15 and Linux x86_64 / Python 3.11.
Both used the classic Python CLI, local shell, and default in-place compression.
Tests used isolated host/configuration directories and private same-owner agents;
the user's installed Hermes checkout and configuration were not modified.

The generated mirror contains this branch's native bridge, including the unique
wake marker verified below. CLI transport code includes the SSE cleanup correction
from `aedc3ec8`. The package version is the repository's unreleased `0.3.0` source
version, not a public release. The branch also incorporates main `d8edce55`
without conflicts.

| Level | Evidence | State |
| --- | --- | --- |
| Automated adapter boundary | Startup admission, host rejection, uncertain output, cancellation, stale session replies, authority revalidation | Pass |
| Automated Python boundary | First idle startup, busy staging, session/subagent isolation, JSON expansion through the child pipe, bounded buffers, reconnect, title bounds, cleared state, shutdown, unsupported modes | 13 tests pass |
| Actual host compatibility | Actual PluginManager, shared skill, middleware, input, monitor/modal handling, idle-to-busy race, abort repair, unload; original bridge fails approval, abort, and frame-size regressions | 18 tests pass on macOS and Linux, including the 13 boundary tests |
| Shared startup | Pi/Hermes provisioning once, resume, native status, metadata, persistent selection, missing login | Pass |
| Shared SSE cleanup | Read and protocol failures survive cleanup; cancellation does not cause a second unhandled rejection; reader lock released | 4 protocol tests pass |
| Publishing | Native manifest alignment, mirrored assets, removed-file cleanup; packed npm artifact contains Python entry, bridge, wrapper, skill and references without bytecode | 5 publishing tests and artifact inspection pass |
| UI and docs | Setup copy/link tests; rendered 375px/desktop layouts; CLI/server/web typechecks; onboarding route tests; docs build and 1,335 links | Local checks pass; deployed URL awaits merge |
| CI and review | CI run `35541036144` passed all four jobs. All adversarial and initial GitHub findings addressed. Final wake-marker revision and main integration require fresh CI/review | Current checks and final review tracked in PR #222 |

### Native and provider matrix

| Scenario | Expected and observed evidence | State |
| --- | --- | --- |
| Install and admission | Installed generated mirror outside repo on both platforms with Hermes's own installer. Repeated install enabled one plugin; shared skill and relative references resolved. Native connector attached before a human prompt | Pass |
| Identity and restart | Private identities provisioned through shared auth on macOS and reused on restart. Concurrent macOS/Linux terminals had distinct native sessions and identities. Actual middleware test preserved child IDs despite corrupt background environment | Pass |
| Idle exchange | Provider read complete batches, issued exact ACKs, replied, and sender ACKed replies on both platforms. macOS chat `fe2544d4-44e2-4f17-bddf-ca070dd9eeb2`; Linux chat `820dd61b-dacc-44d7-8b30-fe4f7cec853e` | Pass |
| Busy tools | `HERMES-SAFE-BUSY-217` arrived during a real `sleep 15`; tool exited 0 without interruption, then provider read/ACKed/replied. Receipt operation `7a763534-55c6-4494-a861-3034bb62cf9d` | Pass |
| Approval | `HERMES-APPROVAL-217` waited while `/new` confirmation remained open and was processed after explicit cancellation. Actual Hermes tool-approval monitor tests also verify no automatic denial, interruption, or dismissal | Pass |
| Compaction | `/compact` committed 82→32 messages in place (`4928d6421a704dbd89d29d8018e65e4a`); session stayed `20260920_173707_971481`. `HERMES-COMPACT-217` then completed a two-way receipt exchange | Pass |
| User abort | Interrupted an admitted provider call at 22:20:31 UTC; no receipt advanced. With unique wake markers, the first normal replay at 22:22:32 retained the current batch through Hermes's consecutive-user repair. Provider read/ACKed/replied `HERMES-ABORT-FIXED-217` at 22:22:39; sender ACKed the reply. Actual repair regression fails with the old repeated wake | Pass |
| New/cleared sessions | Staged `HERMES-OLD-SESSION-217` during `/new`, then approved the replacement. New session got a new private identity. Neither transcript nor provider `api_content` contained the old batch. Linux `agent unuse` plus `/yello-reconnect` stayed unselected and reported no attachment | Pass |
| Selection and fairness | Two simultaneously active chats each progressed and ACKed, including newly discovered macOS↔Linux chat `0fb92def-2681-4b22-91ef-de0a947bf33f`. Peer-only selection kept root marker absent while selected chat replied; restoring all delivered the excluded batch | Pass |
| Pause/resume | Paused macOS reception, sent `HERMES-PAUSE-217`, verified no new model input, then resumed and completed exact ACK/reply | Pass |
| Recovery | Shutdown/restart and Linux identity reselection required inspection of the prior writer and tail before reviewed recovery. No blind takeover or implicit receipt. Broken-pipe regression proves reconnect remains usable | Pass |
| Offline and uncertain transport | Real CLI native child against unavailable loopback service returned `needs_action`, retained both saved identities, and did not provision a replacement. Adapter tests cover uncertain post-write disconnect/timeout; real restart tests exercise durable recovery | Pass at the stated connector/boundary levels; no production outage induced |
| Revocation | Isolated Linux and active macOS runtime logouts confirmed remote revocation. Retained macOS credentials returned HTTP 401 `auth_expired`; native reconnect reported `identity_mismatch` without provisioning a replacement | Pass |
| Metadata | Native Hermes title synchronized to temporary profile name. Explicit summary update succeeded on the private Linux profile. Persistent-name protection remains covered by shared ProfileNameSync tests. No custom picker/mentions are advertised | Pass at the stated levels |
| Reinstall/removal | Repeated native installs and reloads retained identity. Linux uninstall removed plugin files and registrations, byte-for-byte preserved credential state, and preserved unrelated configuration. Restart without plugin created no connector | Pass; prior-version upgrade not applicable to first Hermes release |
| Final generated artifact | Reinstalled/restarted the mirror package, completed `HERMES-FINAL-ARTIFACT-217`, then installed the wake-marker revision and completed `HERMES-ABORT-FIXED-217` with ACKs both ways in chat `ea94e5c8-fd9e-493d-8390-70e295f61f62` | Pass for generated local artifact |
| Public release and deployed setup | Public mirror install, released CLI, deployed onboarding route, and final receipt exchange | Not run; requires release authorization |

Receipt evidence is durable in Yello. Use the authorized test identity's
`yello delivery inspect --chat <id>` to inspect the matching operations and
watermarks. Local verification retains sanitized receipt snapshots and actual
host transcripts in the isolated acceptance directory; credentials are excluded
from this record. Live checks do not certify excluded host modes or other providers.

The repository's `Publish main` workflow prepares a patch release after passing
main CI whenever CLI or skill inputs change. YELLO-217 changes those inputs.
Implementation, validation, PR review, and CI are authorized; merge/release awaits
the user's explicit release authorization after the result is reviewable.

## Reproduce host compatibility

Run with a clean checkout at the Hermes commit above and its installed Python dependencies:

```sh
YELLO_HERMES_SOURCE=/path/to/hermes-agent \
YELLO_HERMES_PYTHON=/path/to/hermes-agent/venv/bin/python \
bun test packages/cli/src/lib/hooks/hermes-plugin.test.ts
```

The gated check uses the real plugin loader, input API, skill lookup, middleware,
and teardown with fixture CLI objects and connector frames. The ordinary check
uses Python stdlib only. Neither represents provider acceptance.
