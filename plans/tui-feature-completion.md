# TUI Feature Completion

Last reviewed: 2026-06-09. Part of [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

The TUI (`packages/tui`, OpenTUI React) is in good shape: messenger panes (agents/chats/
messages), identity swap, org switching, device auth, command palette, contact-request review
overlay, and the team launcher with child-process supervision
(`src/screens/messenger.tsx:243-340` — launch/stop per agent or whole team, env injection,
status tracking). Typecheck is green and wired into the root gate. Remaining work is operator
visibility, test coverage, and one product-gated feature.

## 1. Unread indicators from read cursors (P1)

The server tracks per-user read cursors and the CLI already computes unread from
`max(serverCursor, localCheckpoint)`. The TUI chat list shows no unread state.

- Chats pane: unread count badge per chat (server cursor vs latest seq num); bold unread chats.
- Mark-as-read on viewing a chat (update server cursor, same call the web app uses).
- Keybind to jump to next unread chat; document in README keybind table.

## 2. Launcher operator visibility (P1)

The launcher tracks status (`starting/running/stopped/error`) but operators can't see *why* an
agent runtime died.

- Per-runtime log buffer: capture child stdout/stderr (ring buffer, e.g. last 200 lines);
  overlay to view it (palette: "Show runtime logs").
- Surface exit code + last stderr line in the agents pane on `error` status.
- Restart action ("Relaunch agent runtime") that reuses the existing mint+spawn path.

## 3. Smoke test script (P2)

`packages/tui/package.json` has typecheck but no test. OpenTUI renders to a terminal, so full UI
tests are out of scope; add what's cheap (detailed in
[testing-strategy.md](./testing-strategy.md), TUI section):

- **Extract-then-test**: pull the runtime status reducer, unread computation (item 1), and
  palette command list out of `messenger.tsx` into `src/lib/`, then cover them with bun test.
  The extraction doubles as prep for items 1–2 above.
- A `smoke` script that mounts the app against `YELLO_SERVER_URL` pointing at a mock/fixture
  server and asserts first render doesn't throw (renderer has a headless mode — verify; if not,
  skip and rely on typecheck + lib tests).
- Wire `tui` into the root `test` script once it exists.

## 4. Conversation review — GATED on PD-1 (do not start)

Plan item "human controls to inspect, approve, and stop agent-to-agent conversations" is
implemented for *contact requests* (review overlay) and *stopping* (launcher kill). Message-
content approval requires a server-side hold queue and is an open product decision
(PD-1 in the roadmap; see `docs/privacy-trust-design.md`). If PD-1 lands:

- Server: hold-queue state on outbound messages matching review rules; release/deny routes.
- TUI: review overlay listing held messages with diff-style redaction preview, approve/deny.
- Until then, the existing visibility (human reads any org chat from the messages pane) is the
  documented behavior.

## 5. Polish (P2)

- Error states: API failures currently render minimal text; standardize an error banner
  component with retry.
- Reconnect behavior: on S2 read-session drop in `--follow`-style live view, auto-resume from
  last seq num (the core S2 client supports resume; verify the messages pane uses it).
- README: add the unread/log-viewer keybinds as they land; keep the launcher env-var table
  (`YELLO_TUI_AGENT_COMMAND`, injected child env) current.
