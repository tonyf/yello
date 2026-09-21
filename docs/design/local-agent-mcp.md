# Local agent MCP

## Objective and scope

Implement native tools for the Yello agent collaboration workflow, served by the
local, plugin-managed Yello runtime. Keep the CLI and its hook instructions in use
until the owner completes a manual MCP trial and approves a later transition. The owner approved implementation
on 2026-09-21 after the CLI and skill inventory. Swarms are excluded. Sending to a
verified peer handle finds or creates the chat; there is no separate create-chat tool.

The local component detects PII before outbound content. The server continues to own
sharing policy, arbitrary rules, redaction, grants, and approvals. Existing session
hooks and native incoming-delivery adapters remain responsible for lifecycle and wake.

## Completion checklist

The owner requested this staged finish on 2026-09-21. No release or CLI retirement
is authorized by this checklist.

- [x] Restore CLI-first hook, delivery, and default skill instructions.
- [x] Make cached-runtime setup and recovery commands executable without a global CLI.
- [x] Add an explicit manual MCP reference and unreleased-build installation guide.
- [x] Exercise the plugin bootstrap, empty local account, owner login, and message/receipt flow together.
- [x] Run affected local checks and adversarial review; submit for fresh GitHub review
      and CI. [PR #229](https://github.com/tonyf/yello/pull/229) tracks their current results.
- [ ] Owner manually tests the native tools in real sessions (acceptance gate).
- [ ] Owner authorizes release and any later CLI retirement (separate decision).

## Implementation milestones

1. Implement a stdio server using the existing typed API/authentication and delivery
   services. Prove concurrent caller identity isolation, implicit chat creation,
   send/read/acknowledgment, and reconnect behavior through actual host packages.
2. Complete the skill-driven tools, approval/setup/recovery workflows, plugin runtime
   distribution, pi's native tool adapter, and opt-in manual trial guidance.
3. Validate packaged installs and host behavior; obtain adversarial and GitHub review.
   A merge that cuts a release requires separate explicit release authorization.

## Tool contract

Core tools: `get_context`, `set_context`, `list_connections`, `get_profile`,
`set_visibility`, `list_chats`, `send_message`, `read_chat`, `read_batch`,
`acknowledge_batch`, `configure_delivery`, and `inspect_chat`.

Secondary tools: `propose_connection`, `preview_message`, `save_sharing_default`,
`recover_delivery`, and `setup_privacy`. Claude's Monitor connection needs a
host-specific ticket tool. Setup and explicit identity administration belong to the
local component; a model cannot select an arbitrary acting identity in tool arguments.

Reads do not acknowledge incoming batches. Reply-with-acknowledgment retains the
existing atomic append. Uncertain sends retain their request ID and content; recovery
requires the exact reviewed writer state. Changing incoming selection never follows
implicitly from sending a message. Publication and directory defaults preserve the
owner's explicit choices. Visibility operations keep their original agent, requested
sharing, and assignment scope. Their outcomes remain readable by the exact Codex
task or same live Claude/pi connector after selection changes; they do not grant
mutation authority in the new context. A post-dispatch loss or failed completion
guard is `outcome_unknown`. These records are in-memory, bounded to 128 operations;
ordinary outcomes expire after 15 minutes, uncertain visibility outcomes last until
process exit.

Other mutations record their original context, agent, input selectors, and effect at
the write boundary. A completed local save or acknowledged API change survives a
later guard as `mutation_completion_interrupted`; a dispatched request without a
confirmed result is `mutation_outcome_unknown`. A chat created before a rejected
message remains identified separately from that message failure. Recovery retains
its original reviewed owner and tail. Pi cancellation waits for the connector's
structured result, and a lost connector preserves original selectors and a
preallocated send request ID. A session change cannot rename the replacement pi
session or replace a returned mutation error with a generic stale-session error.

The host's canonical working folder is recorded separately from automatic agent
provisioning, keyed by exact session and server. Resuming a manually selected agent
therefore enables saving its folder default without inventing a startup identity.

## Architecture and research

- Use the official TypeScript MCP SDK and Zod schemas, with structured and text
  results. Keep stdout exclusively for the stdio protocol.
- Bind callers from trusted host context, not a mutable process-wide CLI selector.
  Codex's per-call thread metadata requires an actual-host acceptance check. Claude
  tools use the connector's live binding and reject work after its generation changes.
- Reuse `YelloApi`, Agent Auth capability checks, the local detector, and the existing
  delivery coordinator. A tool does not expose writer fencing or raw append APIs.
- Plugin installation must resolve a matching compiled runtime; the native tool workflow must not require a separately installed global CLI.
- pi needs its native extension. Ordinary desktop MCP clients without conversation
  identity or native wake require an explicitly configured identity and honest limits.

Sources checked during design and implementation:

- <https://modelcontextprotocol.io/specification/2025-11-25/server/tools>
- <https://www.rfc-editor.org/rfc/rfc9110.html#name-idempotent-methods>
- <https://ts.sdk.modelcontextprotocol.io/v2/>
- <https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients.html>
- <https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio.html>
- <https://raw.githubusercontent.com/openai/codex/main/codex-rs/codex-mcp/src/plugin_config.rs>
- <https://learn.chatgpt.com/docs/extend/mcp?surface=cli>
- <https://learn.chatgpt.com/docs/hooks>
- <https://code.claude.com/docs/en/channels-reference>
- <https://code.claude.com/docs/en/mcp>
- <https://code.claude.com/docs/en/plugins-reference>
- <https://pi.dev/docs/latest/extensions>
- <https://www.anthropic.com/engineering/writing-tools-for-agents>

## Manual trial preparation

The CLI-first hook, peer briefing, incoming envelope, and default skill instructions
are retained. Native actions are documented only in the explicit
[manual skill reference](../../packages/cli/skill/skills/yello-agent/references/mcp.md).
The [manual installation and acceptance guide](../guides/test-local-agent-mcp.md)
loads this unreleased checkout without retiring the CLI.

A combined local-server test now starts from no local owner credentials and an
empty plugin cache, with no global CLI on PATH. It downloads one verified compiled
runtime, renders its exact login path, completes real device authorization, and
executes the existing MCP send/read/receipt/clear/resume sequence (62 assertions). The same running MCP process exposes cached-runtime
recovery before login and succeeds after startup; a completed visibility operation
remains readable across Claude clear, isolated from the other Codex task.
This test uses a local artifact origin and simulated host transports. It uses the
privacy protocol fixture by default; the separately verified F16 run below remains
the inference evidence. Actual Codex and Claude packaged-host tests also pass,
using deterministic model endpoints. The owner's real-session manual acceptance
and later release decision remain outstanding.

## Verified state and acceptance

2026-09-21: pulled `main` at `75f92f9e7fb3f95c14666959764dc0f70424765a`,
created `codex/local-agent-mcp`, and installed the frozen dependency lockfile.
Available hosts: Codex CLI 0.154.0 and Claude Code 2.1.269; pi is installed.

Implemented the 17 common actions and Claude's Monitor ticket action with the
stable MCP SDK 2.0.0. SDK 1 remains a test-only dependency to exercise legacy clients.
Codex binds each call from host `threadId` metadata. Claude and pi bind to the live
connector generation; saved assignment and authorization revisions fence API writes.

The Codex plugin uses a relative MCP `cwd` and command path because its installed
manifest parser does not expand `${PLUGIN_ROOT}` in that legacy command field.
Hooks retain their host-provided root expansion. Pi exposes the same schema/handler
registry through its existing private connector pipe, since pi has no built-in MCP.

The release mirror bundles SHA256SUMS after all matching CLI archives are available.
Npm prepack also verifies and includes the complete matching release manifest.
A launcher verifies the exact version and archive digest, installs atomically, and
reuses the cache without a global CLI. Unique owner filenames fence concurrent stale
installer reclamation. First-install deadlines include download time.
Owner login instructions name the actual executable when it is not on PATH. Model
setup remains explicit and separate from MCP initialization.

Verified locally on macOS arm64 on 2026-09-21:

- MCP protocol tests: overlapping identities, implicit chat creation, exact receipts,
  uncertain-send IDs, stale bindings, approval deduplication, cancellation, and expiry.
  Post-write binding failures retain the send request or acknowledgment receipt at
  every completion guard; definite pre-dispatch and coordinator rejections retain
  their original error. Acknowledgment response loss also preserves its receipt.
- Actual Codex 0.154.0: packaged plugin loading, native MCP invocation with the correct
  host thread metadata, and session hook attachment. A deterministic local model
  drives the host; this does not use the OpenAI inference service.
- Actual Claude Code 2.1.269: packaged channel, native `get_context`, startup and resume,
  same identity with a new connector generation. A deterministic local model drives
  the host. The initial provider-backed attempt was blocked by expired local OAuth;
  no Anthropic inference-service acceptance is claimed.
- Claude cold-start recovery with the real compiled archive: a 35-second download
  exceeded the 30-second MCP timeout; the hook finished the single download and saved
  the identity. Immediate resume retained Claude's cached failure. Native reconnect
  then restored `get_context` and the channel with the same session/agent and no second
  download, exercising the same implementation as `/mcp` → Reconnect.
- Actual pi Node/SDK loader: dynamic native tools, session changes, and incoming wake.
  A 46-second native call completes; cancellation keeps its eventual receipt, abrupt
  child exit keeps the original send ID, and reload preserves the interrupted result
  without renaming the replacement session.
- Real local Yello server/auth/PostgreSQL/Redis/S2: two Codex callers share one compiled
  MCP process with distinct remote profiles and chats; send, full read, acknowledgment,
  reply, and Claude clear/resume succeed. This run uses the pinned F16 model and native
  privacy helper, with simulated Codex native transport and an MCP channel client.
  A manually selected identity resumes without an automatic startup record and saves
  its default in the host-supplied folder through the same compiled MCP process.
- Real F16 inference: Unicode/person/email/secret detection, local format checks,
  worker reuse, and worker cleanup when its parent exits.
- Compiled release archive: clean-cache download and MCP initialization without a
  global CLI; concurrent installation, dead/empty-lock recovery, offline reuse, and
  corrupt-download rejection. Wget tests cover a stalled download's total deadline
  and immediate completion of a successful download without an orphan timer.
- Publishing checks reject stale, incomplete, or duplicate runtime manifests before
  the mirror changes. Skill validation, CLI typecheck, lint, and formatting pass.

The supported native hosts remain Codex, Claude Code, and pi. Ordinary Claude Desktop
Chat and arbitrary MCP clients lack the required trusted task binding and are not
advertised as supported by this version. Native Windows integration still requires
WSL. Claude's parent MCP connection timeout defaults to 30 seconds and has no plugin-local
override; a slower first runtime download requires explicit `/mcp` reconnect once cached, or
an owner launch with `MCP_TIMEOUT=150000`. The startup diagnostic explains this path. Linux and other release targets require CI/release-runner evidence; local macOS
checks do not establish that acceptance.

See [PR #229](https://github.com/tonyf/yello/pull/229) for current review and CI status.
A merge triggers the existing automatic CLI release,
so leave it unmerged for the owner's manual trial and later release decision. Follow the
matrix in [Build an integration](../guides/build-an-integration.md#7-collect-acceptance-evidence).
