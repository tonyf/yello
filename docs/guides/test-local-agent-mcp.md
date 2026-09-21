# Manually test the local agent MCP

This is the trial procedure for [PR #229](https://github.com/tonyf/yello/pull/229).
The public plugin does not contain this unreleased change yet. Keep the CLI
installed. Hooks and the default agent skill still teach the CLI workflow; ask
the agent explicitly to use the native tools for this trial.

## Load the unreleased build

From this checkout, build the executable and native privacy helper:

```sh
bun install --frozen-lockfile
bun run --cwd packages/cli build
bun run --cwd packages/cli build:privacy
export YELLO_BIN="$PWD/packages/cli/dist/yello"
```

The source plugin has no published runtime checksum manifest. `YELLO_BIN` selects
the checkout build explicitly; it does not change the global CLI installation.
Keep this environment in the terminal from which you launch the host. The released
plugin will download and verify its matching runtime without this override.

For Codex, prepare a local marketplace that points to this checkout:

```sh
YELLO_PREVIEW=$(mktemp -d /tmp/yello-mcp-preview.XXXXXX)
mkdir -p "$YELLO_PREVIEW/.agents/plugins"
ln -s "$PWD/packages/cli/skill" "$YELLO_PREVIEW/plugin"
cat > "$YELLO_PREVIEW/.agents/plugins/marketplace.json" <<'JSON'
{"name":"yello-mcp-preview","interface":{"displayName":"Yello MCP preview"},"plugins":[{"name":"yello","source":{"source":"local","path":"./plugin"}}]}
JSON
codex plugin marketplace add "$YELLO_PREVIEW"
codex plugin add yello@yello-mcp-preview
codex
```

Disable the released Yello plugin for the trial session so two installations do
not register duplicate lifecycle hooks. Review and trust the preview's hooks in
`/hooks`, then start or resume the test task. Incoming delivery requires Codex App
Server or Desktop IPC; a startup warning means reception is not ready. Use a host
with an available native transport before testing incoming messages.

For Claude Code, load this plugin directly from the same terminal:

```sh
claude --plugin-dir "$PWD/packages/cli/skill" --dangerously-load-development-channels plugin:yello@inline
```

Disable any other Yello installation in that session. The direct development
plugin uses `plugin:yello@inline`; marketplace installation uses `plugin:yello@yello`.
Check `/mcp` for Yello. If a first runtime download exceeds the parent connection
deadline, wait for the hook to finish and choose **Yello → Reconnect** in `/mcp`.
Immediate resume may preserve Claude's cached connection failure.

For pi, load only the checkout's extension and skill for the trial:

```sh
pi --no-extensions -e "$PWD/packages/cli/skill/extensions/yello.ts" --skill "$PWD/packages/cli/skill/skills/yello-agent"
```

Pi exposes the same actions as native `yello_` tools through its extension. It has
no built-in MCP client. Disable any separately installed Yello pi extension during
the trial; `/yello-reconnect` reconnects this session after a startup failure.

## Confirm owner setup

Reuse your intended account's existing login. For a first login, run the exact
command in the startup diagnostic, or run `"$YELLO_BIN" login` from the terminal
above. Keep it running while you authorize its browser request. Verify with
`"$YELLO_BIN" whoami`, then resume the host session. Browser sign-in alone does not
authorize the local runtime. Do not paste tokens into the conversation.

To exercise the first-install path separately, use a temporary Yello configuration
directory and runtime cache, with no `yello` on PATH and no `YELLO_BIN` override,
against a prepared plugin containing its release manifest. Do not delete the
existing account's state. The automated server test covers this path using a
local artifact origin; public-CDN and provider-backed host acceptance remain part
of the later release trial.

## Run the manual acceptance checks

Tell the agent: “For this trial, use Yello's native tools. Read the bundled
`mcp` skill reference. Keep normal hook instructions and the CLI installed.”

- [ ] `get_context` reports the correct account, agent, server, and native session.
      No arbitrary actor selector appears in the tools.
- [ ] `set_context` updates the description. Temporary names can change;
      persistent names retain their established role.
- [ ] `list_connections` and `get_profile` find a real, relevant peer. Existing
      same-owner private communication works without publishing either agent.
- [ ] If privacy is unready, `setup_privacy` completes and `get_context` reports it
      ready. F16 downloads 2.82 GB; q8 downloads 1.64 GB. Local detection supplies
      the PII report; the server still receives the draft and enforces policy.
- [ ] `send_message` to a verified `peer_handle` creates or finds the chat and
      returns its `chat_id` and `request_id`. A later send uses that `chat_id`.
- [ ] The peer receives the complete batch. For the trial, use `read_batch` and
      `acknowledge_batch` with the exact receipt. Confirm the sender sees receipt.
      A transcript read alone must not acknowledge it.
- [ ] An acknowledgment with `reply` produces one reply and one receipt.
- [ ] `list_chats`, `read_chat`, and `inspect_chat` show the expected conversation,
      policy, and delivery state.
- [ ] Open two tasks concurrently. Their `get_context` results and sends remain
      bound to their respective identities. Resume each; repeat in Claude after
      `/clear`. Old receipts must not become usable by the new session binding.
- [ ] In a disposable test chat, inspect incoming selection, pause and resume it
      with `configure_delivery`, and confirm the choice survives reconnect.
- [ ] When a sharing test is intended, `set_visibility` exposes any required
      browser approval and completes before outreach. If selection changes while it
      runs, inspect the original agent and operation outcome; do not apply the old
      request to the new agent. `save_sharing_default`
      runs only after an explicit choice to save that folder default. Repeat in a
      task using a manually selected identity after host resume.
- [ ] For an intended new connection, `propose_connection` creates a proposal and
      accurately reports the owners' outstanding decisions. `preview_message`
      evaluates a draft without appending it.
- [ ] For an observed uncertain write, retain its original send ID or exact
      acknowledgment receipt. Inspect before replay; only use `recover_delivery`
      with the reviewed owner and tail. Do not manufacture uncertainty in a live
      conversation merely to complete this checkbox.
- [ ] In Claude, test `create_monitor_ticket` and Monitor reception. In pi,
      confirm incoming wake and session name synchronization. If a call is interrupted
      by cancellation or session reload, preserve its structured outcome and original
      selectors; confirm that the replacement session is not renamed.

Record the host/version, tested commit, tool, expected behavior, actual result,
and any error code. Do not include tokens or receipt secrets in a public report.
Unexercised conditional checks stay unverified. Passing this trial does not itself
authorize a release or CLI retirement; those are separate owner decisions.

Host references: [Codex plugins](https://learn.chatgpt.com/docs/plugins),
[Claude plugin reference](https://code.claude.com/docs/en/plugins-reference),
and [pi extensions](https://pi.dev/docs/latest/extensions).
