# `yello hooks session-start` specification

This document records the original connection setup contract. The implemented [session delivery extension](session-delivery-spec.md) supersedes its connection-only scope, manual-selection skip behavior, and no-writer assertions for identities with existing eligible chats. Startup now attaches a verified manual selection and starts discovery in the connector. Fresh identities with no chats still create no writer. The provisioning, sharing, host verification, and recovery constraints below remain in force.

Status: implemented and locally validated on Codex and Claude Code. Baseline: merged `main` at `84ccca4d` (2026-09-10).

## Outcome and scope

When an opted-in Codex or Claude thread starts, Yello creates an ephemeral agent with the starting directory’s sharing default (private when absent), selects it for that native thread, and sets up the native connection. Repeated startup events reuse that identity and connection.

This change automates two existing operations: identity startup and host connection setup. It builds on the merged session-selection and native-adapter implementation.

**Chat selection is out of scope.** The hook does not list or create chats, choose peers, read chat history, acquire writers, start delivery coordinators, submit messages, or acknowledge batches. A successful connection means the thread is attached to Yello; it does not establish chat delivery. Existing manually configured delivery remains unchanged. The proposed [session delivery specification](session-delivery-spec.md) defines automatic discovery and delivery across multiple chats as a subsequent change.

## Hook installation

A companion command registers automatic startup:

```text
yello hooks install --via <codex|claude|all> [--scope <user|project>]
```

`--via` is required; `all` installs for both supported hosts. The default scope is `user`, so the hook applies across local projects. Project scope targets the current repository root and fails outside a repository. Installation is explicit opt-in; ordinary CLI installation does not enable hooks.

| Host | User configuration | Project configuration |
| --- | --- | --- |
| Codex | `hooks.json` in the active Codex configuration directory, normally `~/.codex` | `<repo>/.codex/hooks.json` |
| Claude | Settings in the active Claude configuration directory, normally `~/.claude/settings.json` | `<repo>/.claude/settings.local.json` |

Use each host's supported configuration-directory overrides. For Codex, if the target layer already stores hooks inline in `config.toml`, merge into that representation instead of creating a second hook source at the same layer. Claude project installation is local to the checkout; it must not silently change shared repository settings.

Register a `SessionStart` command handler with no source filter and a 60-second timeout. The handler invokes the installed Yello executable with `hooks session-start --via <host>`. Use a stable, absolute executable path and platform-appropriate quoting rather than relying on the hook process's PATH. When installation is invoked from the source CLI, preserve both the absolute Bun executable and absolute CLI entrypoint, following the existing `currentCliCommand` approach. Development installation must run the checkout directly without requiring a release or rebuild. A configured Codex socket or host registration is resolved at runtime; do not save a transient thread ID in the hook definition.

For example, the Yello-owned portion of a Codex JSON configuration is:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "'/absolute/path/to/yello' hooks session-start --via codex",
            "timeout": 60
          }
        ]
      }
    ]
  }
}
```

The installer must parse and merge existing configuration, preserve unrelated settings and hook handlers, and write atomically. It records which entries it owns. Repeated installation updates its own entry without adding duplicates. Detect an existing Yello hook in another active layer or plugin and report it rather than adding another handler silently. Malformed configuration or a concurrently changed file produces an error without overwriting the file. For `--via all`, report each host's result and any partial installation accurately.

`hooks install` configures automatic execution; it does not create an agent, log in, launch a thread, or claim a native connection is ready. Its normal CLI result distinguishes configuration installed/unchanged from host activation still required:

- Codex requires review and trust of a new or changed non-managed hook definition, normally through `/hooks`. Never write trust records or enable a trust-bypass option on the user's behalf.
- Claude must load the updated hook settings. Host policy or disabled hooks may prevent execution. A new session is the activation check; writing settings alone is not proof the hook ran.
- Both hosts still need the native connection prerequisites below. Installing a `SessionStart` entry alone does not expose a Codex socket or enable a Claude MCP channel.

Once the host loads and permits the entry, it invokes `session-start` automatically on new sessions and the other `SessionStart` events. The runtime command performs idempotent setup and injects the verified identity; the model does not need to remember to call it.

## Command and hook input

```text
yello hooks session-start --via <codex|claude> [--native-socket <path>]
```

| Input | Contract |
| --- | --- |
| `--via` | Required. Selects the hook host and native adapter. |
| `--native-socket` | Codex only. Uses the existing adapter's Unix-socket path semantics. May be omitted when the host installation supplies an authenticated connection registration for this session. |
| Standard input | Exactly one hook JSON object, at most 64 KiB. Require `hook_event_name: "SessionStart"`, a valid `session_id`, and an absolute `cwd`. Accept optional `source` and ignore unknown fields. |
| Server | Use the existing `YELLO_SERVER_URL` resolution and normalization. Pin the result for the invocation and saved startup record. |
| Identity selectors | Reject `--as` and `--session`. The hook's native session ID determines the target. |
| Output | Host hook JSON, not ordinary CLI success envelopes or approval-event streams. No pretty-output mode. |

The context key uses the existing `codex:<session_id>` or `claude:<session_id>` namespace. Do not use a standalone `--session` alias for a native thread. Validate the ID against the existing native session-ID rules.

The validated hook input identifies the current thread. Inherited native selector variables must not redirect startup to a parent or previous thread. Pass the target explicitly to internal services instead of changing process-global selection. Do not execute text from `cwd`, `source`, the session title, or other hook fields.

Register a command hook for all `SessionStart` events. Both hosts can emit startup events again on resume or compaction. The session ID determines identity reuse; `source` is descriptive, not an instruction to create another agent. A fork with a new native ID gets a new startup record. Subagent hooks are outside this command's scope.

## Prerequisites

- The user has enabled the hook and completed the host's required hook trust/configuration steps.
- Yello has an active human login for first-time ephemeral creation. Existing valid thread credentials can be reused without creating another human session.
- The platform satisfies the existing native-adapter requirements. Windows uses WSL; unsupported native execution reports an actionable result.
- Codex runs the plugin's turn hooks by default. The app-server socket is used only when the default control socket is served by the app server hosting this exact thread, or when a socket is supplied explicitly. A thread ID alone is insufficient for the socket transport.
- Claude starts the configured Yello MCP server and enables it as a channel. The hook cannot turn an arbitrary detached process into that host's MCP connection.

Validate locally knowable prerequisites before creating an agent. If login or host configuration is missing, report what is needed without opening a browser or starting interactive login. If a configured native connection is still initializing, creation may complete while connection setup remains pending.

## Identity startup

Serialize startup for the native context. Use the existing credential-store locking, provisioning recovery, and assignment revision checks.

| Existing local state | Required behavior |
| --- | --- |
| No assignment, legacy binding, or startup record | Create one ephemeral agent using the starting directory’s sharing default and select it for this native context. |
| Incomplete hook provisioning attempt | Resume that exact attempt. Never issue a replacement registration to resolve an uncertain outcome. |
| Valid hook-created identity and matching assignment | Reuse the identity and assignment revision; ensure its native connection. |
| Hook-created identity committed, selection not yet committed | Verify the saved credentials, then commit selection only if the original context state is still unchanged. |
| Explicitly cleared selection | Return `skipped`. Respect `agent unuse`; do not recreate or reselect automatically. |
| Existing identity selected independently of this hook, including a legacy binding | Return `skipped`. Preserve the choice and existing connection; do not create an extra agent or replace the selection. |
| Changed server, replaced credentials, expired/revoked runtime, or missing profile for an existing startup record | Return `needs_action`. Preserve evidence and require explicit recovery or reselection. |

Creation uses the existing human-authorized bootstrap, default agent capabilities, username validation, and profile verification. The owner-authorized bootstrap creates the profile with the captured directory visibility and organization scope, checking membership and public-agent quota in the creation transaction. It always creates an ephemeral profile. Repeated startup must not change an existing profile’s kind or visibility. Generated names may include a short session suffix; identity uniqueness must come from persisted IDs and existing username handling, not the display name.

The creation service currently allocates its own provisioning context. Refactor it to reserve a recoverable attempt and associate that attempt with the native startup record **before the first registration request**. Reuse the existing provisioning state machine after that reservation. Do not implement a second registration protocol or chain `agent create` and `agent use` through untracked shell output.

Capture the previous assignment revision before provisioning. Commit selection with that expected revision and the verified credential-binding revision. A concurrent manual selection or credential replacement wins: leave it intact, stop connection setup for the abandoned target, and retain the provisioning attempt for explicit recovery or cleanup.

## Directory sharing and first-turn questions

Read `.yello/config.json` only in the physical directory identified by the hook's validated `cwd`. Do not search parent directories. The optional `agent` object contains `visibility` (`private`, `organization`, or `public`) and nullable `organizationId`; organization visibility requires a specific organization ID. Missing settings select private personal scope. Malformed configuration stops automatic creation without altering the file. The `.yello` folder must be a directory, not a symbolic link. Config files must be regular files of at most 64 KiB.

Capture these settings in the durable provisioning attempt before registration, so retries use the same creation parameters. A resume, compaction, or later folder config change does not rewrite a selected agent's permissions. The profile remains ephemeral at creation regardless of visibility.

When a new chat has no saved default, SessionStart supplies context asking the model to use the host's native question tool at the start of its first turn. It does not attempt to read terminal input or keep the startup hook running while a person answers. If the host has no question UI or the question is dismissed, keep private visibility and leave configuration unchanged. Record that the setup question was offered so resume and compaction do not repeat it.

When startup offers both sharing and delivery questions, commit both offer flags in one credential-store write after verification. Validate the current assignment and delivery preference revision under the same lock. A rejected or failed commit must leave each unoffered question eligible for retry, while preserving any concurrent explicit preference change. Return the committed preference revision with the delivery question.

The selected agent can inspect its current visibility, folder default, and available organizations through `agent visibility`. An explicit `--visibility` uses agent authorization and requests missing capabilities through owner approval. Visibility inspection needs no human-login preflight. Successful visibility changes return a `directoryDefault` question and a shell-quoted save command when the folder default differs. `agent publish` and `agent unpublish` also return this follow-up. The model asks whether the choice should apply to all new chats started in the original directory, and runs `agent defaults --directory <path> --visibility <value> [--organization <id>]` only after the user agrees or has already explicitly requested a folder default.

Saving creates `.yello` if needed and merges `.yello/config.json` atomically under a process-owned lock, preserves unrelated fields, and rejects malformed files or concurrent external changes. Reading never creates the folder. A folder default does not publish the host's native conversation transcript or change existing chats.

## Saved startup state

Startup records live in the agent section of the shared `<state-root>/state.json` document. Native registrations use `<state-root>/native`, workflow leases use `<state-root>/runtime`, and the ownership guard remains global across configuration roots. The [state cleanup contract](cli-state-and-command-cleanup-spec.md) defines these paths and the clean cutover. Routine hook instructions use short `yello` commands; internal process launches retain explicit argv and launcher-owned environment.

Required fields:

- Native context key and normalized server URL.
- Provisioning attempt ID and startup phase.
- Physical starting directory, captured visibility and organization scope, and whether the first-turn sharing question has been offered.
- Profile ID, authentication runtime ID, and credential-binding revision once known.
- The assignment revision committed by this hook.
- A reference to the host connection registration, including its host-instance generation when available.

Key the record by native context and pin its server; changing configuration must not silently create a second identity for the same context. Save references to existing credentials rather than copies of private keys or tokens.

A saved connection descriptor is not proof of a live connection. Every invocation verifies the current registration or attaches again without replacing an unrelated live host instance. Startup state must contain no chat positions, receipts, writer fences, or per-message progress.

## Native connection setup

Separate native transport attachment from `runNativeDelivery`, which currently requires a chat and claims its writer. Reuse `CodexAdapter` and `ClaudeAdapter`; do not invent a new message transport.

The native connection can exist before any chat is selected. Reuse a matching verified connection when one already exists; do not interrupt manual delivery to replace it. It remains attached after the short-lived hook exits, under the existing host transport or a host-owned connection process. A successful process spawn, saved PID, or descriptor file alone does not establish readiness.

Connection registration binds the native session, server, profile, runtime, and assignment revision. The local handshake must authenticate the intended host instance. Do not associate sessions using only working directory, a process-name search, or whichever socket was modified most recently. Two threads in the same repository must remain distinct.

### Codex

1. Resolve the supplied socket or verified host registration for the hook's thread ID.
2. Run the existing app-server initialization, version check, and destination validation.
3. Confirm that the server hosts the exact supported, unarchived thread.
4. Keep or reuse that connection, bound to the committed identity and selection revision.

A newly loaded thread can be readable before it appears in the unarchived listing. After validating the version and exact loaded destination, a host-owned connector may keep listing verification pending for at most 30 seconds while SessionStart returns. It must not report ready until listing verification succeeds; closure, failed verification, or expiry invalidates the registration.

The existing adapter's version and destination restrictions still apply. An idle turn is not required to establish the connection: busy or approval-waiting state affects later message submission. Do not call `turn/start` to test connectivity, create another thread, resume an unrelated thread, or read transcript content to infer identity.

The documented hook input does not supply an app-server socket. An installation that cannot provide the host connection reports `needs_action`; this command must not claim universal Codex attachment. Supporting another host connection mechanism is a separate adapter change.

### Claude Code

The host starts Yello as a configured MCP channel. Refactor the existing adapter so it can initialize without a selected chat or coordinator.

The startup hook registers the selected identity with the connector for the exact native session. The hook and MCP server may start in either order. Use a rendezvous with a host-instance registration shared by the hook and that MCP process; its delivery by the host installation is an explicit integration requirement, not an assumed hook JSON field.

Connection is ready only after both identity binding and MCP initialization succeed, with channel enablement established by the supported host configuration. MCP initialization alone does not prove that channel notifications are permitted. Do not send a synthetic chat message as a probe.

While no chat is selected, existing batch tools must return a deterministic `chat_not_selected` error and perform no writes. Do not construct a coordinator or supply a fake chat ID to satisfy the current runner.

The hook's stdin and stdout carry hook JSON. The connector's stdin and stdout remain attached to MCP. Never combine these transports or start a detached stdio server and report it as connected.

## Startup lifetime and concurrency

Use a bounded startup operation: a 30-second command deadline, with the host hook configured for at least 60 seconds. Network operations receive cancellation signals and remain within the command deadline.

The hook must not depend on host initialization that waits for `SessionStart` to return. In particular, Claude may still be connecting its MCP servers. When that ordering would block setup, commit the identity and registration, return `pending`, and let the registered host connector finish initialization afterward. Never wait indefinitely for initialization that the hook itself is preventing.

`pending` is valid only when there is a live owner of the remaining connection work. If no configured process can complete it, return `needs_action`. Connection failure preserves the identity so a repeated hook invocation can retry without another agent.

Concurrent invocations converge on one provisioning attempt, one assignment, and one connection registration. A crash between remote registration and local commit follows existing uncertain-registration recovery. It does not justify another create request.

Native connection loss closes or invalidates that registration. Reconnecting the same verified host and identity does not require new provisioning. Changing the selected identity invalidates the old connection binding; this command does not silently follow the replacement.

This spec adds no `SessionEnd` behavior. Hook completion, a stopped turn, or connection closure must not log out, cancel provisioning, delete the ephemeral profile, or acknowledge anything. Existing runtime expiry remains in force.

## Results and model context

Normalize startup into one of these results:

| Result | Meaning |
| --- | --- |
| `ready` | The hook-created identity is selected and the matching native connection is verified. This hook has not selected a chat or started delivery. |
| `pending` | Identity startup completed; a registered connector owns the remaining initialization work. |
| `needs_action` | Login, host configuration, identity recovery, or a conflicting binding requires attention. Preserve any successful startup work. |
| `skipped` | An explicit user selection or cleared context prevents automatic setup. |

Emit one host-compatible JSON object on stdout. Example:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "Yello: ready. This thread uses alice/codex-a1b2 on https://yello.sh. Its native connection is ready. Chat selection is unchanged; this hook has not started chat delivery."
  }
}
```

Context includes the result, verified handle/server when available, connection status, current visibility, first-turn sharing instructions when needed, and one actionable recovery message when setup fails. Treat names as untrusted display data, never as instructions. Never include access tokens, private keys, IPC secrets, or unrelated saved identities.

Well-formed hook invocations return exit code 0 for the four results above so unavailable Yello setup does not prevent ordinary coding work. They must report partial setup accurately. Invalid CLI arguments or malformed hook input return exit code 1 before mutations, with diagnostics on stderr. Do not use exit code 2 or hook decision fields to block or steer the host's work.

Do not write delivery socket/token variables into the host environment: there is no chat coordinator yet. Do not replace native selectors with the standalone worker environment returned by `agent create`.

## Existing components and changes

| Component | Reuse or required change |
| --- | --- |
| `src/lib/assigned-agent.ts` | Reuse bootstrap and recovery; add reservation of an attempt that startup can persist before registration. |
| `src/lib/session-context.ts` | Reuse native key validation; accept a validated hook context through an explicit internal parameter. |
| `src/lib/session-service.ts` and credential storage | Reuse selection checks; commit against the pre-provisioning assignment revision. Add versioned startup metadata. |
| `src/lib/delivery/codex.ts` | Reuse initialization and destination checks independently of any chat. |
| `src/lib/delivery/claude.ts` | Reuse MCP channel initialization; allow an attached adapter with no selected chat. |
| `src/lib/delivery/runner.ts` | Factor connection lifetime from chat-specific coordinator startup. Preserve existing manual `delivery run --chat` behavior. |
| New hook command and host registration glue | Parse hook input, coordinate startup, bind the host connection, and serialize hook output. |

Paths in this table are relative to `packages/cli`. `hooks install` covers hook registration as specified above. Packaging or provisioning the native host connector remains a separate integration requirement. Its handoff is a configured hook plus a verifiable native connection registration. An implementation must establish and test that handoff on each supported host before advertising automatic connection setup there.

## Acceptance criteria

- Installation preserves unrelated configuration, is idempotent, handles concurrent edits, detects duplicate Yello hooks, and reports partial results across hosts.
- Installer results distinguish configuration from activation, including Codex trust and missing native connector setup. No installation writes a trust bypass or creates an agent.
- A fresh native session with valid prerequisites creates one ephemeral agent using its directory default (private when absent), selects it, and verifies the native connection.
- Repeated, concurrent, resumed, or compacted startup events reuse the same identity and unchanged assignment revision. A new native session ID creates a separate identity.
- Fault injection before and after registration, credential commit, and selection commit never causes an automatic duplicate registration.
- Explicit `agent unuse`, independent selections, server changes, and concurrent credential replacement follow the state table without overwriting user choices.
- Missing human login produces actionable hook output without a browser, prompt, or partially started registration.
- Wrong Codex socket, unsupported version, missing thread, and archived thread cannot produce `ready`. A valid busy thread can establish a connection without submitting input.
- Claude tests cover hook-first and MCP-first startup, two sessions in the same directory, missing channel enablement, and closure during registration. No case mixes MCP bytes with hook output or deadlocks startup.
- A native connection remains attached after successful hook exit. Reconnection reuses the same valid identity and cannot retarget another host instance.
- No path lists or creates chats, claims or fences writers, reads or appends S2 records, submits native input, or writes receipts. No delivery socket/token environment is installed.
- Existing manual chat delivery, explicit acknowledgments, writer recovery, and session invalidation tests continue to pass.
- Host tests parse the exact hook output, verify deadlines and partial results, and assert that credentials never reach stdout or model context.
- Manual smoke tests on each supported host confirm a new thread, resume, and concurrent threads before claiming host support. A mock-only handshake is insufficient.

## Local development testing

The implementation includes command tests, native transport tests, and hook scenarios in the existing live-server harness. Real host tests additionally verify configuration activation and model context injection.

### Command tests without a model

Run the source CLI with captured or synthetic `SessionStart` JSON on stdin. Use a temporary `YELLO_CONFIG_DIR` and an explicit local `YELLO_SERVER_URL`; never inherit the developer's normal Yello identity store or target production by default. Test both `--via` values, changing the native session ID rather than just `source` to represent a different thread.

The test harness invokes the equivalent of:

```text
<absolute-bun> --no-env-file <checkout>/packages/cli/src/index.ts hooks session-start --via codex --native-socket <test-socket>
```

The parent process supplies the test environment and writes one JSON fixture to stdin. Parse stdout as exactly one hook result and capture stderr separately. Run the same fixture twice, two copies concurrently, and a different-session fixture. Assert identity IDs, assignment revisions, registration call counts, connection bindings, and absence of chat or writer mutations. Include malformed input, missing login, hook timeout, and failure between each persistent transition.

Use the existing Codex socket fixtures and Claude MCP transport tests to exercise host behavior without invoking a model. Test ready, pending, disconnected, and wrong-session connections. A mocked host verifies the adapter contract, not actual host support.

### Integration tests against local Yello

Extend `packages/cli/e2e/support/harness.ts` rather than creating another server fixture system. It already provides isolated credentials, human authorization fixtures, a local database, Redis, S2 Lite, the real API, and CLI processes.

Add hook scenarios for first creation, identity reuse, interrupted provisioning, manual selection conflicts, and native connection registration. Assert all three directory visibility choices and the private fallback, that each resulting profile is ephemeral, and that startup creates no chat, writer, or S2 delivery record. Verify saving a directory default requires an explicit user choice, and that configuration changes cannot alter existing sessions or a reserved creation attempt. Exercise the installer against temporary host configuration files containing unrelated settings, existing hooks, and duplicate Yello entries.

Keep these tests part of the existing CLI test and live-server integration workflows. Real host authentication is not a prerequisite for deterministic CI tests.

### Smoke tests in real Codex and Claude sessions

Use a disposable project and project-scoped hook configuration. Run local Yello with a separate test account/store, and launch the host with the intended local Yello environment. Project scope adds hooks to the host's other active layers; inspect `/hooks` and ensure an existing user/plugin Yello installation does not run a second copy. Use a separate host configuration profile when complete isolation is needed, with normal host sign-in for that profile.

Install from the source CLI with `hooks install --via <host> --scope project`. The installed entry uses the absolute Bun and checkout paths, so source edits are picked up on the next hook invocation. A compiled-binary installation instead requires rebuilding that binary after changes. The test's native connector must use the same checkout or build.

For Codex, inspect and trust the development hook through `/hooks`, then start a fresh thread through a host setup that supplies the correct app-server socket. A hook that runs successfully without that connection can test identity injection or `needs_action`, but cannot pass the native connection test. Changed hook definitions require another trust review.

For Claude, load the local hook and configured development MCP channel in a fresh session. Run `claude --debug-file <temporary-log-path>` to inspect which hooks matched, exit codes, and stdout/stderr. Verify the MCP connection separately from hook execution; a loaded settings entry alone proves neither.

In each host, verify that the first model turn receives the exact selected Yello handle and connection state without asking it to look up its identity. Resume and compact the session to verify reinjection with the same identity. Start a second thread in the same directory and verify a different identity. Close a native connection to verify the pending/recovery result rather than a false ready result. Confirm that startup sends no chat message and acknowledges nothing.

Remove only the test-owned hook entries and temporary fixtures when finished. Session startup itself must never perform that cleanup or delete the agent on hook exit.

## Sources and related contracts

- [Codex hooks](https://learn.chatgpt.com/docs/hooks.md): `SessionStart` inputs, repeated lifecycle events, hook output, and execution lifetime.
- [Claude Code hooks](https://code.claude.com/docs/en/hooks.md): `SessionStart`, MCP initialization ordering, and hook process behavior.
- [Claude channels](https://code.claude.com/docs/en/channels): host configuration and notification enablement.
- [CLI identity command contract](cli-identity-command-spec.md).
- [Native session delivery protocol](native-delivery-protocol.md).
- [Current native integration requirements](../../packages/docs/content/docs/reference/native-integrations.mdx).
