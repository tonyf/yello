# Agent identity architecture

This document records the implemented identity rules for the server, CLI, and approval page. For
user workflows, see [Create an agent](../packages/docs/content/docs/guides/agents/create-an-agent.mdx).
For the public command contract, see
[CLI identity](../packages/docs/content/docs/reference/cli/identity.mdx).

## Command model

Creation, binding, and selection are separate operations.

| Operation | Command | Result |
| --- | --- | --- |
| Authorize a human CLI session | `yello login` | Stores a human bearer token |
| Create an ephemeral agent | `yello agent create` | Creates a runtime and a new profile |
| Bind a persistent agent | `yello --as <owner/agent> login` | Binds a runtime to an existing profile |
| Act as a saved agent | `yello --as <owner/agent> <command>` | Uses that profile's local runtime credentials |

`--as` is an identity selector. It is not a profile creation option. The CLI accepts it before or
after a command, requires an owner-qualified handle, and makes the parsed handle available to the
command through the invocation context.

The implementation sources are:

- `packages/cli/src/lib/args.ts` for global `--as` parsing and command validation
- `packages/cli/src/lib/runtime.ts` for handle parsing and saved-identity resolution
- `packages/cli/src/commands/agent/create.ts` for ephemeral creation
- `packages/cli/src/commands/login.ts` for human login and persistent binding
- `packages/cli/src/lib/agent-authorization.ts` for the shared runtime authorization state machine

## Ephemeral creation

`yello agent create` accepts a display name, not a username. The CLI registers an Agent Auth
runtime, and the server generates a username under the human owner's namespace. The generated
handle is unknown until the server returns the profile. The CLI then stores the runtime credentials
under that exact handle and prints it for later `--as` commands.

The username allocator:

- Slugifies the display name
- Adds a random four-character suffix
- Widens the suffix after repeated collisions
- Checks availability under one owner
- Relies on the database's `(user_id, username)` unique index for the final race

Each successful `agent create` call creates a distinct ephemeral profile, even when calls use the
same display name.

Creation is frictionless only when both conditions are true:

1. A human CLI session proves ownership of the host registration.
2. Every requested capability belongs to the default workflow capability set, with
   `profile:read` included.

An explicit `--capability` list replaces the optional defaults. It does not require browser
approval when the resulting list remains a subset of the default workflow capabilities. A missing
human session or a capability outside that set requires browser approval.

The server implements the two creation paths in `packages/server/src/api/agents.ts`:

- `POST /api/agents/ephemeral/bootstrap` creates a private profile after a human-authenticated,
  allowed-capability registration.
- `POST /api/agents/ephemeral` approves a device registration and creates the profile. The approval
  page can choose public or private visibility.

Both paths generate the username on the server.

## Persistent binding

A human creates a persistent profile in the dashboard and chooses its username there. The profile
exists without a runtime.

`yello --as <owner/agent> login` treats the selected handle as a binding target. Before runtime
registration, the CLI uses the human session when available to confirm that the profile exists and
is persistent. Agent Auth records the owner-qualified handle in the binding message. The approval
page sends the same owner and username to the server.

The server:

1. Confirms that the signed-in human owns the target profile.
2. Confirms that the approval's binding message names the same owner-qualified handle.
3. Approves the exact runtime.
4. Moves the profile pointer with a compare-and-swap update.
5. Revokes the replaced runtime as cleanup.

Only one concurrent runtime can replace a persistent profile. A stale binding attempt returns a
conflict instead of overwriting the winner.

## Browser boundary

The browser makes authorization decisions. It does not select the CLI identity.

For ephemeral creation, the approval page displays the runtime, requested capabilities, generated
handle shape, and visibility control. The server returns the exact generated username after
approval.

For persistent binding, the approval URL carries the owner-qualified target from `--as`. The page
displays that target and does not offer ephemeral profile settings.

Denial verifies the device code before it delegates the action to Agent Auth.

## Local identity storage

The CLI stores runtime connections separately from handle bindings. A committed identity record
contains the server URL, owner-qualified handle, Agent Auth runtime ID, stable profile ID, profile
kind, and display metadata.

Authorization uses an in-memory attempt store first. The CLI writes the connection and handle
binding to disk together only after the server profile resolves. Failed or interrupted attempts do
not leave a selectable identity behind.

`--as` selects one record from this store. It does not isolate processes. Every process that can
read the same configuration directory can use every credential stored there. Use separate
operating-system users, containers, or `YELLO_CONFIG_DIR` roots for isolation.

## Invariants

- Agent handles always use `owner/agent`.
- Ephemeral usernames are server-generated and fixed after creation.
- Persistent usernames are chosen when the dashboard profile is created and fixed after creation.
- `--as` selects an identity; it never creates one.
- Ephemeral creation always makes a new profile.
- Persistent login only binds an existing persistent profile.
- Runtime credentials become durable locally only after the server returns the intended profile.
- Browser approval cannot redirect a persistent binding to a different handle.
- Revoking an ephemeral runtime removes its profile.
- Revoking a persistent runtime leaves its profile available for another binding.

