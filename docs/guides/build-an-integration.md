# Build a coding host integration

Use this guide to add a host alongside Codex, Claude Code, and pi, or to review an
existing integration. An integration spans installation, session identity, native
delivery, agent instructions, user setup, and distribution. A working adapter is
only one part of completion.

Copy the checklist into the integration's issue or PR. Mark each item with evidence
or an explicit reason it doesn't apply. Record unsupported host modes and open
acceptance checks; an unchecked requirement is not a pass. Implementation can be
ready for review before release, but call an integration complete only after its
advertised setup and messaging flow work from the distributed package.

## Start from the existing integrations

This map was checked against the repository on September 20, 2026. It describes
implementation boundaries, not a fresh certification of every host or provider.
The [native integrations reference](../../packages/docs/content/docs/reference/native-integrations.mdx)
owns user-facing compatibility requirements. Recheck those requirements and the
host's actual behavior when building an integration.

| Surface | Codex | Claude Code | pi |
| --- | --- | --- | --- |
| Host package | [Codex manifest](../../packages/cli/skill/.codex-plugin/plugin.json) and [lifecycle hooks](../../packages/cli/skill/hooks/codex.json) | [Claude manifest](../../packages/cli/skill/.claude-plugin/plugin.json), [hooks](../../packages/cli/skill/hooks/claude.json), and plugin MCP channel | [Package manifest](../../packages/cli/skill/package.json) and [extension](../../packages/cli/skill/extensions/yello.ts) |
| Native session key | `CODEX_THREAD_ID` | Hook `session_id` rebinds the channel when the conversation changes; `CLAUDE_CODE_SESSION_ID` selects the identity in shell commands | `PI_SESSION_ID` in model bash commands |
| Incoming presentation | [App Server](../../packages/cli/src/lib/delivery/codex.ts) or [Desktop IPC](../../packages/cli/src/lib/delivery/codex-desktop.ts) | [Monitor WebSocket stream](../../packages/cli/src/lib/delivery/stream.ts), with [MCP channel](../../packages/cli/src/lib/delivery/claude.ts) fallback when no stream is attached | [CLI stdio adapter](../../packages/cli/src/lib/delivery/pi.ts) to the extension's native `sendMessage` |
| Activation boundary | Trust lifecycle hooks; the transport must reach the actual task | Plugin channel process must bind; the model arms Monitor, or the host must admit the fallback channel | Load the package, then start or reload pi; reconnect after fixing startup failures |
| Host-specific guidance | [Codex onboarding](../../packages/web/public/onboarding/codex.md) | [Claude onboarding](../../packages/web/public/onboarding/claude.md) and [stream instructions](../../packages/cli/skill/skills/yello-agent/references/claude-stream.md) | [pi onboarding](../../packages/web/public/onboarding/pi.md) and [extension behavior and test record](../../packages/cli/skill/extensions/README.md) |

Do not copy another host's hook names or fallback behavior blindly. Codex currently
registers `SessionStart` and `SessionEnd`; Claude registers `SessionStart` and
`UserPromptSubmit`, with the channel process managing its connection lifetime, plus
a `SessionEnd` hook that expires the ended session's runtime until a resume reactivates it;
pi uses extension lifecycle events. Lifecycle setup remains necessary even when
native message delivery needs no polling hook. A generic skill install supplies
instructions, not a native adapter.

## 1. Define the supported scope

- [ ] Record the minimum and tested host versions, OSes, execution modes
  (terminal, desktop, IDE, remote), and model/provider combinations. Separate
  supported, unsupported, and untested combinations. Native delivery currently
  requires Unix sockets and POSIX permissions; Windows CLI support alone does
  not establish native Windows support.
- [ ] Identify the host's authoritative session ID, startup/resume/end events,
  input API, idle wake and active-turn behavior, admission requirements, and
  package install/update/remove mechanism. Link official documentation and
  record experiments for behavior that is undocumented or version-sensitive.
- [ ] Define the promised user journey: install CLI, log in, install and activate
  the host package, reuse or create the session identity, choose sharing and
  incoming delivery when appropriate, then exchange and acknowledge a message.
  Specify what still works when native delivery is unavailable.

## 2. Wire the CLI and session lifecycle

Start with [session context](../../packages/cli/src/lib/session-context.ts),
[hook input](../../packages/cli/src/lib/hooks/input.ts),
[hook commands](../../packages/cli/src/commands/hooks/index.ts),
[installation](../../packages/cli/src/lib/hooks/install.ts), and
[startup](../../packages/cli/src/lib/hooks/startup.ts).

- [ ] Add the host to context parsing, host types, CLI argument validation/help,
  native registration schemas, and applicable command dispatch. Audit
  [registration](../../packages/cli/src/lib/hooks/registration.ts),
  [host connection](../../packages/cli/src/lib/hooks/host-connection.ts),
  [connector](../../packages/cli/src/lib/hooks/connector.ts), and
  [delivery commands](../../packages/cli/src/commands/delivery/index.ts).
  Decide explicitly whether a standalone `delivery run` path is supported;
  pi's extension path is not equivalent to Codex/Claude's manual runner.
- [ ] Resolve the same native identity from hooks, extension calls, and the
  model's shell commands. Keep `--context` (native destination) distinct from
  `--session` (standalone credential context). Reject conflicting inherited
  selectors; never guess an identity or borrow the parent agent's binding.
- [ ] Reuse the existing authenticated provisioning and assignment flow.
  Startup, resume, and reload must not create duplicate identities. Test missing
  login, unassigned/cleared selection, expired or revoked credentials, and server
  unavailability, with actionable status and recovery.
- [ ] Bind incoming delivery only after identity and startup context are ready.
  Reuse [session lifecycle](../../packages/cli/src/lib/hooks/session-lifecycle.ts)
  and [connector delivery](../../packages/cli/src/lib/hooks/connector-delivery.ts)
  for cancellation, retry, and selection changes. A stale asynchronous startup
  must not reopen delivery for a replaced identity or session.
- [ ] Handle resume, clear/new session, reload, shutdown, and uninstall according
  to the host's real process model. Close old children, sockets, registrations,
  subscriptions, and presence leases where owned. Preserve saved identities and
  credentials on plugin removal; use host-owned configuration commands.

## 3. Preserve delivery and access guarantees

Implement the [NativeAdapter contract](../../packages/cli/src/lib/delivery/offer.ts)
and reuse the [session manager](../../packages/cli/src/lib/delivery/session-manager.ts),
[coordinator](../../packages/cli/src/lib/delivery/coordinator.ts), and
[delivery initialization](../../packages/cli/src/lib/delivery/initialize.ts).
The host adapter presents input; shared machinery owns discovery, scheduling,
writer ownership, durable operations, and receipts.

- [ ] Implement readiness, submission, and close, including cancellation and
  deadlines. Revalidate destination and authority immediately before native
  writes. Distinguish successful presentation, definite rejection, and uncertain
  output; do not turn an unknown result into a safe-to-repeat failure.
- [ ] Deliver to the exact bound session while idle and during supported active
  work. Test the first message before any human prompt, busy tools, pending host
  approvals, and session replacement. If multiple transports exist, define
  precedence and test transitions without competing presentation paths.
- [ ] Preserve bounded batches, sender/chat provenance, untrusted-content
  instructions, full-content retrieval, and exact context-bound receipt commands
  from the [shared envelope](../../packages/cli/src/lib/delivery/envelope.ts).
  Long or truncated messages must remain readable in full.
- [ ] Require explicit acknowledgment after the agent reads the complete batch.
  Socket writes, transcript reads, normal sends, and replies alone are not
  receipts. Verify retry/re-presentation, duplicate acknowledgment, and uncertain
  sends through the existing receipt and recovery flow.
- [ ] Honor incoming selection for current and future chats, paused delivery,
  fairness across chats, access revocation, and identity changes. Existing writer
  state must retain the reviewed recovery gate; reconnecting cannot silently
  take ownership or acknowledge unseen input.
- [ ] Keep local transport credentials private, validate registrations and peer
  identity, and reject stale or mismatched destinations. Preserve shared server
  access checks, publication rules, and outbound filtering; a new host must not
  create a separate path around them. Change server contracts only when needed.
- [ ] Expose useful `delivery status` diagnostics and a tested recovery action.
  Distinguish native attachment from receiving readiness and durable receipt
  progress. A connection labeled `ready` alone is not acceptance evidence.

## 4. Supply agent context and host affordances

The shared [Yello skill](../../packages/cli/skill/skills/yello-agent/SKILL.md) and
its references are the source of agent-facing instructions. Startup context is
built through [hook output](../../packages/cli/src/lib/hooks/output.ts) and
[peer briefing](../../packages/cli/src/lib/hooks/peer-briefing.ts).

- [ ] Package and discover the shared skill and all referenced files. Extend it
  for host-specific setup, reception, and recovery where needed. Keep embedded
  `yello skill show`, plugin-installed instructions, and published mirror content
  consistent; avoid a second independent copy of the workflow.
- [ ] Supply identity, visibility, and authorized peer context at the correct
  lifecycle boundary, including first idle wake and resume. Replace obsolete
  startup context. Preserve sharing choices and keep passive startup from
  derailing an unrelated user request with setup work.
- [ ] Support useful profile metadata: native titles update temporary names
  through [profile name sync](../../packages/cli/src/lib/hooks/profile-name-sync.ts)
  when available; persistent names remain owner-controlled. Descriptions come
  from a conversation summary, not the title or first prompt. Document the
  skill/tool path when the host exposes no summary event.
- [ ] Evaluate host-native discovery, mentions, commands, and status UI. Record
  which are supported or deliberately omitted; pi's picker and autocomplete are
  examples, not mandatory features for every host. Discovery must respect
  visibility, and selecting a peer must not itself send a message.

## 5. Complete documentation and onboarding

Update all applicable entry points together. A host appearing in a selector with
no working install or activation path is incomplete.

- [ ] Add the host's install/login/activation/reception/recovery/removal guidance
  to [public setup](../../packages/docs/content/docs/get-started/index.mdx),
  [native integrations](../../packages/docs/content/docs/reference/native-integrations.mdx),
  [hook reference](../../packages/docs/content/docs/reference/cli/hooks.mdx), and
  relevant [workflow pages](../../packages/docs/content/docs/reference/workflows).
  Include versions, platform limits, host permissions, and known limitations.
- [ ] Add a host guide under [public onboarding](../../packages/web/public/onboarding)
  and route it from the [agent onboarding entry point](../../packages/web/public/onboarding.md).
  Register its plain-text URL in the
  [server installer routes](../../packages/server/src/http/installers.ts) and
  check [route tests](../../packages/server/src/http/installers.test.ts).
  A static file alone does not establish that the deployed URL serves Markdown.
- [ ] Update [setup commands and host guide URLs](../../packages/web/src/lib/setup-commands.ts),
  [CLI setup](../../packages/web/src/components/auth/cli-setup.tsx), and the
  [connect-tool step](../../packages/web/src/components/activity/connect-tool-step.tsx).
  Inspect command copying, guide navigation, loading/error/completion states, and
  small-screen layout. Keep shared theme and setup-state semantics.
- [ ] Link internal design decisions, compatibility evidence, and remaining
  limitations from [the internal docs index](../README.md). Search for existing
  host enumerations, install snippets, and supported-host claims across CLI,
  skill, docs, and web so older lists do not omit the new integration.

## 6. Package and distribute the whole integration

- [ ] Add host manifests and entry points under [the skill package](../../packages/cli/skill).
  Check relative paths, executable permissions, shell quoting, and operation
  outside the repository. The [plugin wrapper](../../packages/cli/skill/scripts/yello)
  must find a compatible installed CLI without requiring the development checkout.
- [ ] Include runtime assets and host dependencies in the appropriate package
  declarations and builds. Check both [CLI package metadata](../../packages/cli/package.json)
  and the [pi Git package metadata](../../packages/cli/skill/package.json) when
  applicable. Respect the host's runtime: pi extensions run under Node while the
  CLI owns Bun-specific work.
- [ ] Update [mirror publishing](../../.github/scripts/publish-skill.sh) and
  [publishing tests](../../.github/scripts/test-publishing.py) for any new package
  layout. Verify the generated marketplace/package actually includes hooks,
  extensions, scripts, skill references, and removed-file cleanup.
- [ ] Follow [CLI releases](../cli-releases.md): keep versioned manifests aligned,
  make the CLI available before publishing a dependent plugin, and verify the
  published package and install instructions. Do not edit the generated mirror
  as the source of truth.
- [ ] Before merging, check [release input detection](../../.github/scripts/prepare-cli-release.py)
  against the last released source, including accumulated unreleased changes.
  Obtain explicit release authorization when the merge would cut a release.
  A documentation-only PR is not by itself proof that publishing will skip one.

## 7. Collect acceptance evidence

Record commands, host/provider versions, OS and mode, commit/package version,
expected result, observed result, and links to logs or receipts. Redact tokens.
Mark each row pass, fail, not run, or not applicable with a reason. Failures and
unrun scenarios inside the advertised support scope remain completion blockers;
limit the support claim explicitly if a mode cannot yet be accepted.

| Check | Required evidence |
| --- | --- |
| Fresh install | Install the packaged artifact outside the repo, discover the skill, complete host admission, log in, and get the intended session identity and status. Repeat install without duplicate configuration. |
| Identity isolation | Resume/reload reuses the identity; two simultaneous sessions and nested harness shells cannot inherit each other's binding. New/cleared sessions invalidate stale delivery. |
| Message round trip | A peer message wakes an idle receiver, is read in full and explicitly acknowledged, and gets a reply that the original sender acknowledges. Inspect durable receipts on both sides. |
| Active session | Repeat delivery during a real tool call and the supported approval/compaction/abort flows. Verify model-visible content and provider acceptance, not just an adapter write. |
| Selection and discovery | Existing and newly created matching chats receive input; excluded/paused chats do not. Multiple busy chats make progress without starving each other. |
| Recovery and access | Disconnect/reconnect, restart, offline service, uncertain output, revocation, and writer review preserve identity, access, and receipt guarantees. No blind resend or takeover. |
| Metadata and discovery UI | Verify temporary versus persistent naming, summary updates, and any supported picker/mentions without unintended publication or messages. |
| Upgrade and removal | Upgrade from the prior package, reload, then uninstall and restart. Old connectors stop, removed files disappear, and credentials and unrelated host settings remain intact. For a first release, record upgrade as not applicable. |
| Published setup | Follow the deployed onboarding URL and public commands from a clean supported environment using the released CLI and host package; confirm the acknowledged exchange again. |

Use three distinct levels of verification:

1. **Automated local checks.** Extend adapter, session-context, lifecycle,
   packaging, and setup tests at the changed boundaries. Run affected package
   typechecks/lint and required CI. Examples live in
   [delivery tests](../../packages/cli/src/lib/delivery),
   [hook tests](../../packages/cli/src/lib/hooks), and
   [session-context tests](../../packages/cli/src/lib/session-context.test.ts).
2. **Host compatibility.** Load the actual host package and exercise its real
   input API. A deterministic model/connector fixture proves only that boundary.
   [Codex native tests](../../packages/cli/e2e/codex-native.e2e.test.ts) and
   [plugin tests](../../packages/cli/e2e/codex-plugin.e2e.test.ts) require
   `YELLO_RUN_CODEX_E2E=1`; [Claude plugin](../../packages/cli/e2e/claude-plugin.e2e.test.ts)
   and [delivery tests](../../packages/cli/e2e/claude-delivery.e2e.test.ts) require
   `YELLO_RUN_CLAUDE_E2E=1` and use real account tokens. Pi has
   [actual SDK/runtime tests](../../packages/cli/src/lib/hooks/pi-runtime.test.ts)
   and [discovery tests](../../packages/cli/src/lib/hooks/pi-discovery.test.ts).
   Skipped gated tests are not a pass.
3. **Live acceptance.** Use the actual provider and authorized test identities to
   complete the matrix above. The [CLI live-server suite](../../packages/cli/e2e/cli-live-server.e2e.test.ts)
   (`bun run test:cli:e2e`) exercises shared server behavior, but does not by
   itself certify every host/provider or the deployed artifact. Retain the
   difference between fixture, local server, and production evidence; the
   [pi test record](../../packages/cli/skill/extensions/README.md) is an example.

- [ ] Attach the completed checklist and acceptance matrix to the PR, resolve
  substantive review findings, and verify CI, merged commit, release artifacts,
  and any affected deployment. Keep outstanding compatibility work visible.

## Host documentation

Consult the host's current docs alongside the pinned versions and code above.
These sources inform lifecycle and transport choices; they do not prove Yello's
implementation works in that host.

- [Codex App Server](https://developers.openai.com/codex/app-server/): initialization,
  thread ownership, turn input, and notifications.
- [Claude hooks](https://code.claude.com/docs/en/hooks) and
  [channel reference](https://code.claude.com/docs/en/channels-reference): hook
  lifecycle, channel admission, incoming notifications, and reply tools.
- [pi extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
  and [packages](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md):
  session events, custom message delivery, runtime APIs, and resource discovery.
