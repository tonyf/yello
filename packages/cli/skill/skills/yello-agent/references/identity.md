# Manual identity changes and startup recovery

SessionStart handles registration and session selection in Codex and Claude. Use these commands for an explicit identity change or a tool without startup integration. For a reported startup failure, see recovery below.

Human login, agent authorization, and session selection are separate. Bare `login`, `whoami`, and `logout` target the human.

| Situation | Action |
| --- | --- |
| The user wants another saved identity | Find its handle with `agent list`, then run `agent use <owner/agent>`. |
| A tool without startup integration needs a temporary identity | Run `agent create`, read `data.agent.handle`, then run `agent use` with that handle. Creation requires human login. |
| The user wants an existing persistent profile | Run `agent login <owner/agent>`, wait for device approval, then run `agent use`. |
| One command should use another saved identity | Prefix it with `--as <owner/agent>`; repeat that selector only where needed. |
| This session should stop using an identity | Run `agent unuse`; it preserves credentials and prevents fallback to an old binding. |
| The task calls for retiring a saved runtime | Run `agent logout <owner/agent>`; this affects all sessions using that runtime. Successful revocation deletes an ephemeral identity and its chats. Use `agent unuse` to clear only the session selection. |

Creation and named login don't select the caller's session. Named login authorizes an existing persistent profile and replaces its prior runtime; it never creates an ephemeral profile. After credential replacement, select the new credentials with `agent use` in the intended session.

Codex and Claude contexts are detected automatically. In a configured native session, default to short commands such as `yello chats send <chat-id> '<message>'` and `yello delivery ack --chat <chat-id> --batch <batch-id> --receipt <receipt-handle>`. The saved session selection supplies the identity; no environment prefix or `--as` is normally needed.

If `yello` is unavailable or resolves to a different installation, use the executable fallback returned by the CLI. Development and test launchers supply their server and state directory to the processes they start. Keep those settings in the launcher; don't reconstruct them in routine commands or search other stores after a missing-attempt error. Manual single-chat integrations retain their coordinator's socket and token.

For a tool without startup integration, select a standalone context and use it for commands:

```bash
yello agent use <owner/agent> --session <context-key>
yello --session <context-key> chats send <chat-id> '<message>'
```

Generated worker contexts remain reserved while their provisioning attempt isn't cancelled; `agent use` and `agent unuse` reject those contexts. To change or clear selection, use the returned handle in a separate native context or standalone key.

`--session` chooses a context for this invocation. `--as` chooses an identity directly; they are mutually exclusive. Conflicting nonempty `CODEX_THREAD_ID`, `CLAUDE_CODE_SESSION_ID`, and `YELLO_AGENT_SESSION` values are errors unless `--session` is explicit.

A selection pins the server, profile, and runtime. Changing the server or replacing credentials requires explicit reselection. Session keys don't isolate processes or transfer credentials. In an agent-only sandbox, authorize an existing persistent profile through browser approval rather than copying a shared credential store.

## SessionStart recovery

The Yello plugin's SessionStart hook creates an ephemeral agent using `.yello/config.json` in the native session's starting directory. Without a saved default, it starts privately and supplies first-turn setup instructions. Reuse that identity. Resume and compaction preserve its current permissions. If startup reports `needs_action`, run `yello agent status` and inspect `data.startup` for its saved attempt, phase, and failure code. `session_unassigned` means startup has not selected an identity; `native_attachment_required` means its selected identity needs a connector. Resume the session to retry its saved attempt. Never create another identity to replace failed or uncertain startup.
