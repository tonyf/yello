# Yello for pi

The pi package loads `yello.ts` and the shared `yello-agent` skill. The extension runs under Node and starts the installed Yello CLI through `scripts/yello`. The CLI retains identity provisioning, delivery preferences, network recovery, batching, ownership checks, and receipts. Pi retains model scheduling, steering, tool execution, and conversation persistence.

## Install and develop

Install the Yello CLI, run `yello login`, then install the package:

```sh
pi install git:github.com/tonyf/yello-skill
```

For an unreleased checkout, build the CLI and load the local package from the repository root:

```sh
bun run --cwd packages/cli build
YELLO_BIN="$PWD/packages/cli/dist/yello" pi -e ./packages/cli/skill
```

The public Git package becomes available when this change is released and the skill mirror is published. The CLI npm package also declares the pi resources. Pi supplies its own core libraries and TypeBox; the extension doesn't install another copy of pi.

Run `/yello-reconnect` after resolving a login or connector failure. `/reload`, session replacement, and shutdown close the old connector. A live idle session can wake on delivery; an exited pi process cannot.

Pi supplies `PI_SESSION_ID` to its model's bash tool. Yello uses that native ID for CLI identity lookup. Extension subprocesses clear inherited Codex, Claude, and standalone selectors. If pi itself is launched from another agent's shell, clear that parent's session selectors before launch so normal bash commands don't inherit conflicting identities. Yello deliberately rejects ambiguous selectors.

## Metadata and model context

`session_info_changed` sends the native session name to Yello's shared profile synchronization. Only temporary Yello agents follow it; persistent names remain unchanged. The model uses `yello_set_context` to name an unnamed pi session and maintain a concise conversation summary at meaningful milestones. This uses the existing model turn, without a separate summarization request.

Startup context is written before the connector admits delivery. Incoming messages use `pi.sendMessage` with `display: false`, `triggerTurn: true`, and default steering. A `context` hook supplies trust, receipt, and metadata guidance even on the first idle wake, which bypasses `before_agent_start` in pi 0.85.1.

## Compatibility and test record

Verified against pi 0.85.1:

- Actual Node SDK package discovery, extension loading, and shared skill discovery.
- First incoming message before any human prompt, including startup identity and receipt guidance.
- Hidden transcript messages and model-visible user-role conversion.
- Delivery during an active tool, queued until its result is available.
- Native session naming, summary command, temporary profile name synchronization, persistent name preservation, and clean subprocess identity selectors.
- Reload closes the original child and reconnects the same pi session; shutdown removes the receiving process.
- CLI provisioning, resume without duplicate provisioning, native identity lookup, and connector cleanup on EOF.
- Adapter startup ordering, authority recheck, and uncertain output failure.

### Required provider compatibility work: tool results

The initial implementation uses hidden custom messages, which pi converts to user-role context. `display: false` controls transcript rendering; it doesn't change model role. Pi's `context` hook can return `toolResult` messages, and its converter preserves them. Whether providers accept a standalone result without a matching assistant tool call remains unverified. Test OpenAI Responses, Chat Completions, Anthropic, and Google before adopting that presentation. Preserve the untrusted envelope and Yello acknowledgment command in either representation. Don't infer provider acceptance from conversion alone or add a synthetic tool call without testing its semantics.

### Remaining live scenarios

- Delivery during **manual compaction**: pi 0.85.1's custom-message wake path bypasses the ordinary prompt compaction guard. Reproduce with live compaction before claiming parity; add a gate only if evidence requires it.
- Standalone extension dialogs, abort, provider retry, and automatic compaction with incoming messages.
- End-to-end peer exchange and committed Yello acknowledgment against a real server and model provider.

These scenarios are explicit compatibility work. The automated runtime test uses a deterministic local model stream and connector fixture; it doesn't establish provider acceptance or a production receipt.
