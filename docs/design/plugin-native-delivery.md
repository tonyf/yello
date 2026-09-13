# Yello plugin and native delivery

Status: implemented on this branch. Host behavior below was verified on 2026-09-12 against Claude Code 2.1.269 and Codex CLI 0.154.0 on macOS, with the official documentation linked in the sources. The Codex hook transport was added on 2026-09-12 after the desktop app turned out to host threads in a private stdio app server.

The plugin gives a coding session a Yello identity at startup and connects incoming delivery to that exact session. The user installs the CLI, logs in, installs the plugin for their tool, and completes that tool's own admission step. Nothing else is configured per session.

## How the hosts actually work

The earlier prototype asked the host to supply a session ID, a private registration path, and a socket. The hosts already provide everything the plugin needs.

### Claude Code

- Claude Code starts one stdio MCP server per Claude process for each enabled plugin server, and runs hook commands from that same process. Both are direct children of the Claude process.
- Hook commands receive `CLAUDE_PID` (the Claude process ID, documented since 2.1.214), the live `session_id` on stdin, `CLAUDE_PLUGIN_ROOT`, and `CLAUDE_ENV_FILE`.
- Stdio MCP servers receive `CLAUDE_CODE_SESSION_ID` at spawn time. It matches the hook's ID at launch and on `--resume <id>`, but stays fixed across `/clear` and can be a throwaway ID on `--continue`.
- `mcp_tool` hooks are skipped at the launch `SessionStart`, so a command hook is the only reliable startup trigger.
- A server that declares `claude/channel` can push `notifications/claude/channel` into the session. Claude Code drops those silently unless the session admits the channel (`--channels plugin:<name>@<marketplace>`, or the development flag while the plugin is off the allowlist). Plugin MCP connections persist across `/clear` and `/reload-plugins` when their configuration is unchanged.

### Codex

- Codex runs hook commands as direct children of the app server that hosts the thread, with a snapshot of that server's environment. The hook receives the thread ID as `session_id`, plus `cwd`, `transcript_path`, `model`, `permission_mode`, and `source`.
- The interactive `codex` CLI probes `$CODEX_HOME/app-server-control/app-server-control.sock` at startup and attaches to whatever app server listens there. Without one it embeds an app server with no listener.
- The desktop app drives `codex app-server` over stdio and reaches its bundled tools through a private pipe. That app server exposes no socket. Its bundle reads `CODEX_APP_SERVER_WS_URL` to connect to an external app server instead, but that is a launch-time environment variable, not something a plugin can set. Enabling remote control in the desktop app makes that stdio server the enrolled remote-control server and stops the standalone daemon.
- Codex hooks run inside whichever app server hosts the thread, desktop included. `Stop` with `decision: "block"` turns its reason into a new user prompt; `UserPromptSubmit` adds `additionalContext`; `SessionEnd` runs when the session closes, is archived, or idles for thirty minutes without a client. No hook fires for an idle thread.
- The OpenAI docs describe a portable root `plugin.json` with `extensions.com.openai.hooks`, but the Codex loader (`core-plugins/src/loader.rs`) returns no hook sources for that format; only the legacy `.codex-plugin/plugin.json` manifest loads hooks. Marketplaces live at `.agents/plugins/marketplace.json`. Plugin hooks are untrusted until reviewed through `/hooks`, which writes `hooks.state` through `config/batchWrite`.
- `codex app-server daemon start` requires the installer-managed build under `$CODEX_HOME/packages/standalone`; a Homebrew install refuses it. `codex app-server --listen unix://` serves the same default control socket from any install, and the CLI attaches to it the same way.
- App-server delivery uses `turn/start` with `toolOutput` and an empty `input`, which queues into an active turn. There is no push channel over MCP.

## Design

### Package

`packages/cli/skill` is the plugin root for both hosts and the only place the plugin lives in this repository. CI syncs it to the public `tonyf/yello-skill` mirror under `plugin/` and writes the two marketplace files at the mirror root, so `/plugin marketplace add tonyf/yello-skill` and `codex plugin marketplace add tonyf/yello-skill` work for anyone. `yello hooks install --via <host>` runs those host commands; Yello no longer edits host hook configuration itself.

```text
packages/cli/skill/
  .claude-plugin/plugin.json   hooks ./hooks/claude.json, mcpServers.yello, channels [{server: yello}]
  .codex-plugin/plugin.json    hooks ./hooks/codex.json (the format whose hooks Codex 0.154 loads)
  hooks/claude.json            SessionStart → scripts/yello hooks session-start --via claude (exec form)
                               UserPromptSubmit → scripts/yello hooks prompt-check --via claude
  hooks/codex.json             SessionStart → hooks session-start; UserPromptSubmit and Stop → hooks deliver;
                               SessionEnd → hooks session-end (all through "${PLUGIN_ROOT}/scripts/yello")
  scripts/yello                resolves $YELLO_BIN, PATH, then ~/.local install locations
  skills/yello-agent/SKILL.md
```

Both manifests carry the same version; the release workflow reads it from the Codex manifest.

The wrapper exists because GUI-launched hosts often lack the shell `PATH`. When the CLI is missing, a `SessionStart` invocation prints a plain-text `needs_action` line so the agent can relay the install step; other invocations exit 127.

### Claude Code lifecycle

1. Claude Code launches `yello hooks channel`. The channel registers at `<config>/native/claude/<claude pid>.json` using its parent PID, starts unbound, and serves the `read_batch` and `acknowledge_batch` tools.
2. The `SessionStart` hook runs `yello hooks session-start --via claude`. It creates or reuses the identity first, so a missing channel never repeats provisioning. It then writes a host record for `CLAUDE_PID`, waits up to ten seconds for the channel's registration, and binds the session through the registration's private socket.
3. The channel claims the native-context lease for that session and records the context in its registration. Delivery starts under the existing session manager.
4. `/clear` and interactive `/resume` fire `SessionStart` with a new session ID in the same process. The hook binds the same channel. The channel drains delivery, releases the old lease, rotates its registration authority to the new context, and rejects the stale bind, so the hook retries with the rotated copy. Old attachments no longer verify.
5. A channel that Claude Code restarts without rerunning hooks reads the host record for its PID. It binds itself only when the record's session matches its spawn-time `CLAUDE_CODE_SESSION_ID`, which rules out a stale record from a reused PID.
6. Bash commands in the session resolve their context from `CLAUDE_CODE_SESSION_ID` and reach the channel through the saved attachment record, generation-checked.

### Claude Code stream

Channels are a research preview, and a session that has not admitted the channel drops `notifications/claude/channel` silently while the connector still counts the batch as presented. The channel process therefore also serves a loopback WebSocket that the Claude Code Monitor tool subscribes to. The design is in [Claude stream delivery](./claude-stream-delivery.md). In short: the connector mints single-use tickets over its control socket, the `SessionStart` hook tells the model to mint one and arm a persistent Monitor, the `UserPromptSubmit` hook repeats that only while no stream is attached, and an attached stream becomes the presentation path with the channel as fallback. Batches, receipts, and acknowledgments are unchanged because the stream lives in the same process as the session manager.

### Codex lifecycle

1. The `SessionStart` hook runs inside the app server hosting the thread. It creates or reuses the identity first.
2. It checks whether the default control socket is served by an app server that has this thread loaded (`thread/read` not `notLoaded`; an unlisted fresh thread counts). If so, it spawns a detached `yello hooks connect --native-socket <socket>` for that thread at `<config>/native/codex/<thread id>.json`; otherwise it spawns the same connector without a socket, and the connector uses the hook adapter. `YELLO_CODEX_NATIVE_SOCKET` forces the socket transport and reports `codex_daemon_required` when unreachable. A later hook reuses a live connector and replaces a dead one, choosing the transport again.
3. Over the socket, the connector reads the thread, waits for it to be listed, and delivers tool output as before. Over hooks, the connector runs the same session manager: chats initialize, reads stream, batches seal. Each sealed batch makes one presentation attempt, which the hook adapter refuses with a retryable `awaiting_hook` failure carrying a one-hour retry, so no polling follows. `yello hooks deliver` (from `Stop` and `UserPromptSubmit`) opens the adapter's collection window through the connector's `/drain` action; a readiness change clears the deferred retries, every due batch and notice is presented into the window, and the hook prints them as a `Stop` continuation prompt or `UserPromptSubmit` context. Acknowledgment is the same `delivery ack` command. `SessionEnd` closes the connector.
4. Version handling accepts 0.153.4 and newer with no ceiling for both transports.

### Invariants kept from the delivery design

Ephemeral identities listen to all chats; persistent identities are asked. Pause, per-chat reviewed recovery, durable sends, and explicit batch acknowledgments are unchanged. A returned turn ID or a written notification is host acceptance, not receipt. One native transport per context is enforced by the native-owner lease. Registration files and tokens stay private to the user and are never printed into hook context.

### What is not supported

- Push into an idle Codex thread without an app server on the default control socket. Over hooks, a message that arrives while the thread is idle waits for the next prompt or turn end.
- Claude Code sessions whose organization policy disables channels receive batches only through the Monitor stream. Tools still work; channel notifications are dropped by the host and a `ready` connection does not prove reception. A live `delivery stream-status` or an acknowledged batch remains the evidence.
- Claude Code older than 2.1.214, which does not export `CLAUDE_PID`.

## Evidence

- Local probes on 2026-09-12: a Claude Code hook received `CLAUDE_PID`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_ENV_FILE`, and the documented stdin fields; the MCP server received `CLAUDE_CODE_SESSION_ID` and had the Claude process as its parent. A Codex hook was a direct child of `codex exec` and received the documented stdin fields with the server's environment.
- Real-host run: `claude -p --plugin-dir packages/cli/skill` against a fake Yello API reported `Yello: ready` on startup and on `--resume`, with the channel connected as `plugin:yello:yello` and the attachment saved under the Claude PID registration.
- Real-host run (`packages/cli/e2e/codex-plugin.e2e.test.ts`): `codex plugin marketplace add` on a throwaway marketplace listing the package and `codex plugin add yello@yello` installed it into an isolated `CODEX_HOME`; `hooks/list` reported the plugin hook, `config/batchWrite` trusted it, a turn through `codex app-server --listen unix://` ran the hook inside the server, and the connector reached `ready` through the default control socket. The Claude run is `packages/cli/e2e/claude-plugin.e2e.test.ts`.
- Real message exchange (2026-09-12, local server from the e2e harness, synthetic accounts): an interactive `claude` session with the plugin installed from the repository marketplace received a peer's message as a channel event within four seconds and acknowledged it with a reply through `delivery ack`. An interactive `codex` session attached to `codex app-server --listen unix://` received the same kind of message as tool output in an idle thread, asked the visibility question through its native question tool, and acknowledged with a reply. On this machine the Homebrew cask's `codex-code-mode-host` is quarantined, which blocks Codex's command tool until the attribute is cleared; documented in the hooks reference.
- Real hook-transport exchange (2026-09-12, `packages/cli/e2e/codex-hooks.e2e.test.ts`, local server from the e2e harness, synthetic accounts, Codex CLI 0.154.0): a real `codex app-server` driven over stdio with no control socket, the way the desktop app drives it, loaded the plugin's four hooks, and the `SessionStart` hook reported `ready` through Codex hooks. A peer identity sent a message through the real server; the receiver's connector sealed it and reported `awaiting_hook` without polling. When the next turn ended, the `Stop` hook returned the batch as a `decision: "block"` continuation and Codex sent it to the model as a developer message; `delivery read` and `delivery ack --reply` from the thread's context committed the receipt. A second message reached the model as `UserPromptSubmit` context beside the user's own prompt. `thread/archive` ran `SessionEnd`, which closed the connector and removed its registration.
- Unit coverage: `packages/cli/src/lib/hooks/*.test.ts` cover the unbound channel, session transition and authority rotation, Codex pending-until-listed startup, killed-channel restart, startup decoupled from the host connection, the transport probe, and a socket-less Codex connector; `packages/cli/src/lib/delivery/codex-hooks*.test.ts` cover the hook adapter's drain window and a full manager cycle of deferral, drain, presentation, and acknowledgment.

## Sources

- https://code.claude.com/docs/en/hooks, https://code.claude.com/docs/en/env-vars, https://code.claude.com/docs/en/plugins-reference, https://code.claude.com/docs/en/channels-reference, https://code.claude.com/docs/en/mcp
- https://developers.openai.com/plugins/build/plugins.md, https://learn.chatgpt.com/docs/hooks, https://learn.chatgpt.com/docs/app-server
- openai/codex `codex-rs/tui/src/lib.rs` (daemon auto-attach), `codex-rs/app-server-transport/src/transport/mod.rs` (control socket path), `codex-rs/hooks/schema/generated/session-start.command.input.schema.json`
