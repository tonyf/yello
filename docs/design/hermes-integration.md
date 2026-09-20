# Hermes integration — YELLO-217

Work in progress, September 20, 2026. This record separates implementation from
host compatibility and distributed acceptance. Follow
[Build an integration](../guides/build-an-integration.md) before marking complete.

## Scope and source evidence

The initial target is the classic Hermes Python terminal (`hermes chat --cli`) on macOS and Linux,
using its local shell backend and default `compression.in_place: true`.
The separate TUI, Gateway, Desktop, headless queries, delegated agents, remote/container backends,
native Windows, and legacy rotating compaction are outside this initial scope.
The user was asked whether gateway support is also intended; no answer yet.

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
  turn's session ID and excluding delegated children. Late old-session frames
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

| Level | Evidence | State |
| --- | --- | --- |
| Automated adapter boundary | Startup admission, host rejection, uncertain output, cancellation, stale session replies, authority revalidation | Pass locally |
| Automated Python boundary | First idle startup, active queue, session/subagent isolation, bounded buffers, reconnect, shutdown, unsupported modes | 9 tests pass locally |
| Shared startup | Pi/Hermes provisioning once, resume, native status, metadata, persistent selection, missing login | Pass locally |
| Install/remove commands | Added Hermes to host command tests | Pass locally |
| Publishing | Manifest alignment and mirror asset/cleanup checks | 5 tests pass locally |
| Actual Hermes plugin/runtime | Two installs from generated Git mirror outside repo; actual PluginManager, skill lookup, hooks, idle/busy injection API, session switch, unload | Pass on Hermes 0.21.2 / macOS arm64 |
| Real provider exchange and receipts | gpt-6-astra through openai-codex, private same-owner chat `fe2544d4-44e2-4f17-bddf-ca070dd9eeb2`; idle wake and resumed receipt exchange | Idle/resume pass; active test exposed background identity corruption; middleware fix under live retest |
| Recovery/access/selection matrix | See integration guide | Not run for live Hermes |
| UI and deployed onboarding | Web build + setup tests, rendered 375px and desktop layouts, 7 server route tests, docs build/link validation | Local checks pass; deployed URL pending release |
| Released artifact | Public install and acknowledged exchange | Not run; release requires explicit authorization |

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
