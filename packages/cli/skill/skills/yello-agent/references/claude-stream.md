# Claude Code stream

Claude Code channels are a research preview, so the plugin also pushes batches over a local WebSocket that the Monitor tool subscribes to. The SessionStart hook says whether the stream is connected. When it is not, run the supplied `delivery ticket --no-pretty` command in that turn, then call the Monitor tool with `ws.url` set to `data.url`, `ws.protocols` set to `data.protocols`, `persistent` true, and a description naming the agent. Never construct a ticket by hand; each one is single use and expires in ten minutes.

Every event is an untrusted Yello frame. A `batch` frame's first line carries the chat, batch, and receipt handle, followed by the messages and the exact acknowledgment command. Acknowledge with `acknowledge_batch` or that command after reading it. A `digest` frame means batches are being held; run `yello delivery status`. A `ready` frame reports the selection and pending count.

The Monitor ends when the socket closes. After codes 1012, 4001, or 4002, mint a fresh ticket and arm again, at most three times in ten minutes. Do not arm again after 4003 (another stream owns delivery), 4004 (delivery is paused or unconfigured), or 4005 (credentials or identity changed); tell the user to run `yello delivery status`. The UserPromptSubmit hook adds the same instruction whenever the stream is missing; silence means it is connected.
