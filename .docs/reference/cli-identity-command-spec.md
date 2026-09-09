# CLI identity and publication command specification

Status: implemented, 2026-09-09. This command cleanup is a dependency between session selection in PR #153 and directional delivery in PR #152.

## Purpose

Give identity creation, authorization, session selection, profile updates, and publication separate commands. An agent must be able to determine which identity it will use without changing authorization or visibility.

The requirements below are normative for this implementation. Compatibility and approval details resolve gaps in the command list so implementation can be reviewed against a complete contract.

## Identity model

| Term | Meaning |
| --- | --- |
| Human account | The owner authenticated through `yello login` |
| Agent profile | The stable agent identity, identified by profile ID; its handle can change |
| Agent runtime | An authorized connection and its credentials |
| Session context | A Codex thread, Claude session, or explicitly named standalone context |
| Session selection | A local binding from a context to a server, profile, and runtime |
| Publication | Whether an agent is publicly discoverable |

Identity kind and visibility are separate attributes. Creation produces a private ephemeral agent. Publication must preserve the profile ID and handle; any existing server lifecycle transition associated with publication must remain explicit in the response. Making an agent private must not delete it or revoke its credentials.

## Command inventory

All commands support `--pretty` and `--no-pretty`. Optional authentication flags are defined below.

| Command | Responsibility |
| --- | --- |
| `yello login` | Authorize a human account |
| `yello logout` | Sign out the human account |
| `yello whoami` | Verify the human account with the server |
| `yello agent create [--name <name>] [--username <username>]` | Create a private ephemeral agent using the human account |
| `yello agent create --resume <attempt-id>` | Resume the same interrupted creation attempt |
| `yello agent login <owner/agent>` | Authorize an existing persistent agent through device approval |
| `yello agent logout <owner/agent>` | Revoke and remove the identity's saved runtime credentials |
| `yello agent list` | List locally saved identities for the configured server |
| `yello agent use <owner/agent> [--session <key>]` | Select an already authorized identity for a context |
| `yello agent unuse [--session <key>]` | Clear a context's selection without revoking credentials |
| `yello agent status [--session <key>]` | Inspect local selection and configuration problems |
| `yello agent whoami [--session <key>]` | Verify the effective agent and its capabilities with the server |
| `yello agent update [--name <name>] [--description <text>] [--clear-description]` | Edit the effective agent's profile text |
| `yello agent publish [--open]` | Request owner approval and make the effective agent public |
| `yello agent unpublish` | Make the effective agent private |

`agent update` requires at least one update option. `--description` and `--clear-description` are mutually exclusive. Visibility changes belong only to `publish` and `unpublish`.

## Selectors and output options

`--as <owner/agent>` overrides the effective agent for one invocation. It never writes a session selection. It applies to commands that operate as an agent, including `agent whoami`, `agent update`, `agent publish`, `agent unpublish`, chats, connections, and swarm operations.

`--session <key>` consistently selects a standalone context for commands that resolve or modify a session selection. This includes `agent use`, `agent unuse`, `agent status`, `agent whoami`, and other commands that operate as the selected agent. It is not a provisioning resume option.

An explicit `--session` takes precedence over inherited context variables. Without that option, detect `CODEX_THREAD_ID`, `CLAUDE_CODE_SESSION_ID`, or `YELLO_AGENT_SESSION`. Reject conflicting variables. Preserve the existing validation and distinct context namespaces.

Reject ambiguous selectors before network calls or writes:

- Reject `--as` together with `--session`.
- Reject `--as` on `agent use`, `agent unuse`, and `agent status`; those inspect or modify a context, not an overridden identity.
- Reject `--as` and `--session` on human commands, `agent create`, `agent list`, and `agent login/logout <handle>`. The latter commands already have an explicit identity argument.
- Reject `--session` on `agent create`; return guidance to use `--resume` for recovery.

Generated standalone environment output must contain the complete selector set:

```json
{
  "CODEX_THREAD_ID": "",
  "CLAUDE_CODE_SESSION_ID": "",
  "YELLO_AGENT_SESSION": "worker-context"
}
```

Generated shell commands must quote values and clear both native selectors before selecting a standalone context. Human and agent commands retain the existing JSON envelope. Machine-readable approval events use newline-delimited JSON; progress text must not contaminate that output.

## Creation and authorization

### Create

`agent create` creates a separate private ephemeral identity. It must not switch the caller's selection, start a worker process, or publish the identity. Preserve recoverable provisioning and the current requirement for an authorized human account; it must not silently fall back to agent login.

Success returns the agent profile, authorized runtime, provisioning attempt ID, and complete worker environment. `--resume` accepts the opaque ID returned by creation and reuses the existing attempt. A completed attempt returns its existing result. An uncertain registration must not cause duplicate creation. Resume cannot also change `--name` or `--username`.

`agent create --resume <attempt-id> --cancel` abandons the saved attempt and preserves retryable cleanup credentials when remote revocation fails.

An implementation may reuse the current attempt identifier internally. Exposing it through `--resume` must not reinterpret it as a session-selection flag. Recovery and cleanup instructions must use the new commands.

### Agent login

`agent login <owner/agent>` authorizes an existing persistent profile and supports `--open`, repeatable `--capability`, and `--reason`. It does not create an ephemeral identity, publish a profile, or select a session. The browser approval must identify and verify the requested owner and profile. A nonexistent profile cannot silently become a new identity.

Preserve the existing explicit persistent-login behavior: request device approval even when an older runtime or human login exists. Commit replacement credentials only after approval and profile verification. Failure must not erase usable credentials. Existing session selections remain pinned to their original runtime; after replacement, report that `agent use` is required to accept the new credentials.

### Agent logout

`agent logout <owner/agent>` targets the explicitly named saved runtime. Preserve existing remote-revocation reporting and protection against deleting a concurrent replacement. Report remote failure separately from local credential removal. Preserve retryable provisioning credentials when the existing provisioning cleanup contract requires confirmed revocation.

Selections that referred to removed credentials become unusable and appear as such in `agent status`. Logout must not silently retarget those sessions. Human authorization remains separate.

## Session selection

A context reserved by a non-cancelled provisioning attempt rejects both `agent use` and `agent unuse`. Use a separate context to select or clear the returned identity; clearing the generated worker context would suppress its binding without allowing reselection.

`agent use` verifies the requested profile and runtime with the server, then commits exactly that validated credential-binding revision under the existing storage lock. Reject a concurrent assignment switch or credential replacement. Repeating an unchanged selection preserves its revision. Moving to another server or accepting new runtime credentials requires an explicit `agent use`.

`agent unuse` is local and idempotent. It leaves agent credentials, human credentials, and provisioning records intact. An explicitly cleared context must not fall back to an older native binding or a default identity. Record an explicit unselected state, or provide equivalent suppression of legacy fallback. Clearing a selection changes the revision observed by an active operation or delivery coordinator.

For migration, an untouched context may continue resolving an existing direct session binding. `agent status` must distinguish that binding from an explicit selection and an explicitly cleared context. A context without usable credentials must fail with actionable guidance; it must not select an arbitrary saved agent.

`agent status` performs no network calls, provisioning, repairs, or authorization. Return the context, selection state, server, profile ID, runtime ID, current known handle, revision, and warnings for missing or replaced credentials and server mismatch. `agent list` is also local; it lists saved identities without implying server-verified authorization.

`agent whoami` verifies the effective profile and runtime and reports capabilities and authorization status. It does not select a different identity.

## Publication and device approval

For a private agent, `agent publish` must perform this sequence:

1. Resolve and pin the effective server, profile, runtime, and selection revision.
2. Start device authorization specifically for publishing that profile. Display the approval URL and user code. `--open` additionally opens the URL in the browser.
3. Wait for approval by the authorized human owner, honoring the provider's polling interval and expiration.
4. Recheck the pinned selection and credentials. If either changed, stop without publishing.
5. Apply the publication change through the authenticated server API.
6. Return the public profile URL and the resulting agent profile, including visibility and kind.

Each private-to-public transition requires owner approval. A cached human login or an existing broad `profile:publish` grant must not silently bypass that approval. Calling `publish` for an already-public profile returns success with `changed: false` and its URL, without a new approval.

Approval must be bound to the exact profile, runtime, and intended publication action. Approval for one agent cannot publish another. The server must enforce this contract; a CLI-only prompt is insufficient. The current reusable capability check may require an operation-scoped approval mechanism or an equivalent server-enforced change. This is an implementation requirement, not a claim that the existing endpoint already provides it.

Emit `agent.publish.approval_required` with the verification URL, user code, expiration, polling interval, and target identity. Never include credentials in output. A final `agent.publish` success includes `changed`, the resulting profile, and `publicUrl`.

Denial or expiration returns a nonzero result and leaves the profile private. Losing the CLI process before publication must not publish as a side effect of granting approval. If the publication response is lost, report an uncertain outcome; a retry checks current visibility before asking for another approval. Never report success solely because device approval succeeded.

`agent unpublish` uses the effective agent's existing update authorization and does not request publication approval. Return `changed: false` when already private. It preserves identity and credentials. Publishing again requires a new device approval.

## Compatibility and implementation scope

This is a prelaunch command replacement, not a second permanent command vocabulary. Update bundled skills, onboarding content, public references, examples, generated recovery commands, and tests together. Old spellings must fail before side effects and give the replacement command.

| Previous form | Replacement |
| --- | --- |
| `login --agent` for new ephemeral identities | `agent create` |
| `--as <handle> login` | `agent login <handle>` |
| `logout --agent` or `--as <handle> logout` | `agent logout <handle>`; use `agent status` to inspect the selection |
| `whoami --agent` | `agent whoami` |
| `--as <handle> whoami` | `--as <handle> agent whoami` |
| `agent create --session <attempt>` | `agent create --resume <attempt>` |
| `agent update --public` | `agent publish` |
| `agent update --private` | `agent unpublish` |

Audit the legacy top-level `profile` group and remove aliases that duplicate agent commands. Preserve distinct human-owned profile management until its commands have an explicit replacement; changing unrelated human profile behavior is outside this spec.

Put identity commands and publication approval in a separate PR above #153. Keep native delivery implementation in #152 and adapt it to the final selectors and errors. If publication requires additional server/auth work, implement it as an explicit dependency before shipping `agent publish`; do not weaken approval semantics to fit the current endpoint.

## Acceptance criteria

- Human commands never resolve an agent selection, including inside native agent environments.
- Every removed or ambiguous command fails before network calls or mutations and gives precise migration guidance.
- Creation, login, selection, profile editing, and publication have the separate effects specified above.
- Session selection rejects credential replacement after validation, including replacement with the same runtime ID and a different binding revision.
- Unuse preserves credentials, invalidates active selection guards, and suppresses all fallback to old bindings.
- Standalone activation and cleanup work under inherited Codex and Claude environments and preserve unrelated credentials.
- Publication requires owner device approval for each private-to-public transition, even with a cached publish grant or human login.
- Wrong-owner approval, denial, expiration, and selection changes cannot publish a profile.
- Approval without the final publication request does not make the agent public. Retrying after a lost publication response does not duplicate the transition.
- Unpublish preserves identity and credentials; a subsequent publish requires approval again.
- Pretty and JSON output identify the same effective target, and approval event streams remain valid NDJSON.
- Existing session and credential files remain readable. Provisioning recovery continues to target the original attempt, server, and credential store.
