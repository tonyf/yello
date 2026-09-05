# CLI authentication and credential storage

Status: Accepted design for internal engineering use with PR #113. The behavior below is the implementation contract, not a claim that every requirement is already implemented. The final section identifies the existing foundation and required validation.

## Decision

Yello supports two authentication setups: a human-authenticated environment that can provision agents, and an agent-only environment authorized through external browser approval. Both use the existing Better Auth Agent Auth integration in delegated mode.

The CLI runs inside people's coding agents. Yello does not launch or isolate those processes. Docker orchestration, OS sandbox enforcement, and a credential broker are outside this design.

Many agents can share a machine, working directory, and credential store. Selecting an agent changes which credentials a command uses. It never replaces or revokes the human login or changes a global current-agent setting.

## Supported setups

| Property | Human-authenticated environment | Agent-only environment |
| --- | --- | --- |
| Human authorization | Saved locally, available across working directories | Remains in a trusted browser outside the sandbox |
| Agent authorization | Separate credentials for each assigned runtime | Credentials for the approved runtime |
| Agent provisioning | Uses the saved human session | Requires external human approval |
| Worker creation in PR #113 | `agent create` and `swarm create --spawn` use human authorization | Frictionless creation is unavailable without human authorization |
| Isolation | Processes with the same unrestricted OS access share a trust boundary | The user's sandbox controls access to outside credentials |

### Human-authenticated environment

`yello login` establishes a human session for the selected server and local credential store. That session is independent of repositories, harness sessions, and agent selection.

`yello agent create` uses human authorization to create an agent with its own runtime credentials and session assignment. Harness-launched workers receive their individual assignments through `YELLO_AGENT_SESSION`. They can share the same directory without sharing a mutable execution identity.

For `swarm create --spawn`, coordinator credentials create and manage the swarm. The provisioning operation checks that the saved human owns the coordinator, then uses human authorization to create workers. Both the human session and coordinator assignment remain intact.

The command context keeps provisioning authority separate from execution identity:

```text
Provisioning authority: Alice's human session
Execution identity:    Alice's coordinator runtime
```

Normal agent API calls use agent credentials. Only explicit provisioning operations request human authorization. An agent request that fails authorization never retries with human credentials.

### Agent-only environment

A user who wants only one agent's authority inside a sandbox starts with a fresh Yello credential store there. The sandbox must not have access to the ordinary machine's human credentials or shared SDK host key. A separate configuration path alone does not enforce that restriction.

Inside that environment, the user runs:

```sh
yello login --agent --name "Sandbox worker"
```

The CLI generates local keys, registers a pending runtime, and prints an approval URL and code. The user opens the URL in a trusted browser outside the sandbox, signs in, and approves the request. The CLI polls for approval and saves its agent connection. No human session is transferred to the CLI.

The user can request a narrower capability set with the existing repeated `--capability` option. The server enforces approved capabilities and resource authorization. Selecting a different handle does not grant new server authority.

To bind an existing persistent profile, the user runs:

```sh
yello --as alice/research-agent login
```

Persistent-profile binding currently replaces and revokes the profile's previous runtime. This is an explicit replacement operation, not a way to create an independent worker. A fresh ephemeral agent is appropriate when the existing runtime must keep operating.

The sandbox stores the agent key, connection metadata, and its own SDK host key. The host key supports registration and lifecycle operations, including revocation. It must be generated for this environment rather than copied from a host that manages other agents.

An agent-only environment can use its approved agent operations. It cannot use human-only provisioning endpoints. PR #113's frictionless worker creation must report that human authorization is required; it must not silently create a human login. Additional agents can be authorized through separate browser approval flows.

## Trust model

Processes running with the same unrestricted OS permissions form one local trust boundary. Separate credentials and assignments prevent accidental identity crossover. They do not stop such a process from reading another local credential or selecting another locally available agent.

Harness session IDs, `YELLO_AGENT_SESSION`, and `--as` are selection mechanisms, not security credentials. Agent credentials determine authority at the server. In a human-authenticated environment, the coding environment also has access to the human's local authority.

Users who require a stronger boundary provide a sandbox that excludes human credentials, other agent credentials, and shared host keys. Yello supports authentication inside that boundary without managing it. This is the supported security-conscious setup; a local broker is not required.

## Identity and storage model

Three concepts remain separate:

- **Human authorization** permits account and provisioning operations.
- **Agent credentials** authorize one runtime and its approved capabilities.
- **Execution identity** selects the principal for one invocation.

A profile is the agent's Yello identity. A runtime connection contains its credentials. Handles are mutable lookup names; stable server-issued IDs are authoritative. Persistent profiles survive runtime replacement, but the current server binds a profile to one runtime at a time.

The storage API keeps these responsibilities distinct:

| Record | Scope | Responsibility |
| --- | --- | --- |
| Human session | Canonical server origin and local credential store | Human token, account identity, and expiration |
| Agent connection | Canonical server origin + runtime ID | Runtime credentials, grants, and lifecycle metadata |
| Agent identity metadata | Canonical server origin + profile ID | Owner, current handle, and runtime reference |
| Handle index | Canonical server origin + handle | Resolves a friendly name to an identity |
| Harness binding | Canonical server origin + harness session ID | Assigns a runtime to a worker session |
| Provisioning attempt | Canonical server origin + generated assignment session | Saves requested identity, runtime ID, approval state, and completion for retry |
| Pending registration | Canonical server origin + login target | Tracks authorization without replacing active credentials |
| SDK host identity | Local credential store, with server-side host registrations | Keys used for registration and host lifecycle operations |

These are logical responsibilities, not a requirement for a new file per record. Keep human and agent secrets in separate stores and retain the existing file-based implementation behind typed operations. Multiple saved human accounts per server and multiple simultaneous runtimes per profile are outside this PR's scope.

## Command identity resolution

Login, logout, and whoami share one identity-mode resolver. They default to human mode. `--agent` selects the current agent, and `--as owner/agent` implies agent mode. Agent-only commands always resolve an agent.

Within agent mode, selection precedence is:

1. Explicit `--as owner/agent`.
2. An explicit session flag where supported, followed by `YELLO_AGENT_SESSION`.
3. A detected harness session ID.
4. The existing default session binding for an unsupported harness without an explicit assignment.

The default binding is a compatibility fallback, not a shared role that commands update whenever `--as` is used. Concurrent workers without detected harness IDs need explicit, distinct assignments.

The working directory never selects an identity. A missing, expired, or invalid explicit selection fails without falling through to a different identity or human credentials. Named identity lookup verifies that saved credentials resolve to the requested identity.

## Lifecycle rules

| Operation | Required effect |
| --- | --- |
| `login` | Establish or refresh human authorization |
| `login --agent` | Authorize or reuse the current agent session, using external approval when no human session is available |
| `agent create` | Use human authorization to add an independent runtime and assignment |
| `agent create --session <assigned-session>` | Resume a saved attempt or return its completed assignment |
| `--as alice/worker <command>` | Select worker credentials without changing another session binding |
| `--as alice/worker login` | Request device authorization for a persistent agent, or reuse a saved ephemeral agent |
| `logout` | Revoke and clear human authorization in the selected store and server |
| `logout --agent` | Revoke and clear only the current agent runtime and references to it |
| `--as alice/worker logout` | Revoke and clear only the selected worker runtime and references to it |
| `--as alice/worker whoami` | Report the selected agent, regardless of whether a human session is saved |

CLI capability requests include workflow dependencies: requesting `swarms:manage` also requests `swarms:read`, which management commands need to resolve swarm names and IDs. Both grants are included in device approval.

Named login uses `--as owner/agent` as its only identity selector. An explicit login for a persistent agent requests device authorization, even when human authorization or an older runtime is saved. Unknown handles enter the same browser flow, where the server validates the persistent profile. The CLI verifies the approved handle and profile kind before committing credentials. Existing credentials remain available until approval and commit succeed. A saved ephemeral identity reuses its runtime; missing or nonrenewable credentials produce guidance instead of creating an unrelated identity.

Reusing a named identity preserves its approved capability set unless the command explicitly requests capabilities. It does not require an agent with intentionally limited grants to acquire every default workflow capability.

A login target is explicit: the human session, a named agent identity, or a harness session. Credential lookup, registration leases, pending state, and commit use the same target. Named login never uses the coordinator's harness binding as a replacement candidate.

Stage and validate a replacement before committing it. Revoke only the runtime explicitly being replaced. Removing a session alias alone is distinct from revoking a runtime, which invalidates every alias that references that runtime.

Human logout does not locally delete agent credentials. Agent logout does not delete human authorization. Server expiration and revocation remain independent lifecycle events.

## Concurrency and recovery

Atomic writes and short mutation locks prevent lost updates between CLI processes. Login and agent logout hold the same target lease through completion, including credential lookup and remote revocation. Concurrent provisioning also needs coordination for shared host bootstrap state. Network requests must not hold the general credential-store lock.

A replacement commit checks the expected prior runtime and assignment revision. Metadata refresh preserves that revision, so ordinary commands do not invalidate device approval. Legacy bindings use their saved timestamp until an assignment revision is recorded. Concurrent changes cause a conflict rather than overwriting another process's assignment. Failed authorization preserves active credentials and enough pending metadata for targeted cleanup or retry.

Assigned-agent provisioning saves the generated session and requested name and username before registration. The SDK connection and staged runtime ID are saved together. A late bootstrap, profile lookup, or commit failure preserves this attempt. Both `agent create` and `swarm create --spawn` report the assigned session, known runtime ID, and explicit retry and cleanup commands.

Retry with `yello agent create --session <assigned-session>`. The CLI checks the saved runtime, continues pending approval when available, and finishes profile validation and the atomic assignment commit. A completed attempt returns its existing assignment. Recovery uses the saved username; conflicting supplied options are rejected. A revoked runtime, an identity conflict, or a registration with an unknown outcome never causes an automatic replacement.

Cleanup uses `YELLO_AGENT_SESSION=<assigned-session> yello logout --agent`. It revokes the known runtime before removing its credentials and marks the attempt cancelled. If revocation fails, credentials remain available for another cleanup attempt. Human authorization and other agent assignments remain intact. A registration response lost before the runtime ID was saved requires account inspection because the client cannot safely infer whether registration succeeded.

Saved profile and runtime IDs verify identity independently of mutable handles. A verified rename updates the local handle index and removes the old alias. Ordinary commands continue and report the new handle. Login migrates the alias and directs you to repeat login with the new `--as` selector, preserving credentials and the authorization lease boundary.

Remote revocation and local storage updates cannot form one transaction. Report their outcomes separately. Deleting a local secret does not confirm remote revocation.

## PR integration and validation

The existing foundation includes delegated Agent Auth, device approval, human-only provisioning endpoints, separate human and agent credential stores, and harness session bindings. The agent-only setup reuses that foundation. It requires no new authentication protocol.

The PR implementation uses a shared command identity resolver and a typed agent target for named identities or harness sessions. Login, logout, and agent runtime lookup use that target. Registration commits check the prior binding and atomically write the assignment and identity index. Metadata refresh rejects stale credentials and removes obsolete handle aliases.

Host preparation, agent registration, and profile bootstrap share a provisioning lease so concurrent workers cannot reset each other's host defaults. This lease is separate from the short credential-store mutation lock. The existing storage format represents the logical model without a migration.

Required regression coverage includes:

- Named login reuses saved worker credentials without approval or coordinator replacement.
- Successful and failed named authorization preserve unrelated credentials and bindings.
- Login, logout, and whoami agree on `--as` and `--agent` selection.
- Creating, selecting, or logging out an agent preserves human authorization.
- Worker creation preserves the coordinator's assignment.
- Agent-only browser approval writes no human token into the sandbox credential store.
- Agent credentials are rejected by human-only provisioning endpoints.
- Explicit persistent-profile replacement retains its intended lifecycle behavior.
- Concurrent store mutations and provisioning do not overwrite another worker's state.

This document is internal engineering documentation to merge with the PR. It records the agreed contract; implementation and test results must be assessed separately.
