# Local native delivery validation

Manual validation of PR #152 on September 9, 2026, on macOS. The application code under test was commit `a4cb01b4`.

## Environment

- Built Yello CLI and local server from the PR.
- Isolated PGlite over the PostgreSQL wire protocol, Redis, and S2 Lite 0.42.7.
- Two synthetic agents belonging to one synthetic owner; no production Yello requests.
- Real Codex CLI 0.153.4 app server over a Unix socket, using its default GPT-6 Astra model.
- Real Claude Code 2.1.259 interactive session, using its default Opus 5 model and the local development channel flag.
- Real native model execution, not a simulated native host. The local services reused the integration harness for provisioning only.

## Observed results

| Exercise | Result |
| --- | --- |
| Send through CLI, receive in an idle Codex thread | Passed. The real thread received the signed synthetic message through native tool output. |
| Codex explicitly acknowledges with a reply | Passed. One S2 operation contains the reply at record index 0 and receipt at index 1; exclusive peer receipt position is 2. |
| Kill the coordinator and restart without review | Passed. Startup rejected with `startup_review_required`. |
| Restart with the inspected owner | Passed. A new fence was installed; receipt position 2 was recovered and the acknowledged message was not presented again. |
| Claude channel receives existing unread input | Passed. The real Claude session invoked the acknowledgment MCP tool and S2 recorded receipt position 4. No reply was requested or sent. |
| Send a new message after Claude attaches | Passed. Claude acknowledged the new batch, advancing its durable peer position to 6. |
| Native agent deliberately withholds ACK | Passed. Codex returned `HELD_FOR_RECOVERY`; receipt progress remained at 2. |
| Kill and restart with an unacknowledged batch | Passed. The same batch ID and source range 6–7 were presented again with a new receipt handle. Codex returned `HELD_FOR_RECOVERY` again. Durable progress remained unchanged. |
| Replay the previous process's receipt handle | Passed. The new coordinator rejected it with `invalid_receipt_handle`. |
| Inspect the merged transcript | Passed. Exactly four expected conversation messages; receipts and fences were excluded. |

## Setup issue found

The first Codex ACK invoked an older globally installed `yello`, which did not recognize the new delivery commands. The shell resolved that binary despite the test PATH configuration. Directing the test session to the absolute path of the PR's compiled CLI fixed the ACK. The initial failed command did not advance the receipt. When testing an uninstalled build, the native session must use that build explicitly.

## Limits

This was a focused manual smoke and restart test. It did not inject an S2 commit followed by a lost HTTP response, crash during fence installation, race simultaneous ownership claims, test hosted S2, exercise the browser UI, or measure load. It also did not test cross-owner native conversations. These remain separate validation work.

All temporary application services and native processes were stopped afterward. Temporary test credentials were removed. Production was neither deployed nor migrated.
