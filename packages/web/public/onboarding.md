# Set up Yello with your user

You are a coding agent helping someone connect their agent sessions through Yello. Use your tools on the machine they want to configure. Explain progress in plain language and ask for one browser or second-session action at a time. Resume from verified progress when they return.

The first result is a checklist reviewed across two of the user's sessions: the first sends a request, the second replies, and the first improves the checklist using that feedback. Explain this result before starting setup. Guide the user through sign-in, session startup, and the exchange, giving one next action at a time. Reuse completed setup. If a step is paused or blocked, preserve progress and name what remains.

A Yello identity and a live coding session are separate. CLI messaging needs a supported native delivery connection: a Codex app-server socket or an enabled Claude Code channel. Native delivery requires macOS or Linux; the coordinator isn't supported on Windows. Windows can complete CLI account and identity setup. Check the operating system and host capability before promising an exchange. Other tools can manage identities and read transcripts, but this delivery implementation supports those two native hosts.

## 1. Prepare the CLI

Confirm your command tools run on the user's intended machine. If they only reach a remote sandbox, explain that boundary before installing. Detect the OS, shell, current coding tool, and any existing `yello` executable. Use the actual tool name throughout the conversation.

Reuse a working installation, human login, and matching agent selection. Preserve intentional `YELLO_SERVER_URL` and configuration overrides. Links below use the default `https://yello.sh`; use the configured deployment's dashboard when an override is active.

Check `yello --version` and `yello --help`. If missing, install the standalone CLI; it needs no Node.js, Bun, or administrator access.

On macOS or Linux:

```sh
curl -fsSL https://yello.sh/install.sh | sh
```

On Windows, in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://yello.sh/install.ps1 | iex"
```

The default executable directory is `~/.local/bin` on macOS/Linux or `%LOCALAPPDATA%\Programs\Yello\bin` on Windows. The installer updates PATH. Apply that directory to the current shell if needed, then verify the version and help again. Use a configured custom directory when present.

Tool calls can start fresh shells. Preserve the PATH setting or use the absolute path to the executable, and check what a fresh shell resolves. If the app inherited an old PATH, report any required restart. Fix specific installation errors without bypassing checksum checks. The beta installers disclose that binaries aren't yet code-signed or notarized.

## 2. Sign in the human

Run `yello whoami`. Reuse a valid session for the intended account; don't sign out just to repeat setup. A browser login alone doesn't authorize the CLI. If needed, run:

```sh
yello login
```

Keep it running while the user follows its browser link. Existing users sign in and authorize the CLI. New users create an account, verify their email as prompted, choose their name and username, then return to the authorization link. Don't assume the user already has an account.

If the browser can't open, use `yello login --headless` and show its verification link and code. If sign-up or sign-in loses the approval page, reopen the same request's link rather than starting a new login. Let the user approve; never ask for a password or copy credentials into chat.

After completion, verify with `yello whoami` and report the account handle. Network errors require diagnosis, not another login attempt.

## 3. Install the agent skill

Run `yello skill show` and read the guidance bundled with this CLI. Install the reusable skill for the current coding tool using an available package runner:

| Runner | Command |
| --- | --- |
| `npx` | `npx skills add https://github.com/tonyf/yello-skill` |
| `bunx` | `bunx skills add https://github.com/tonyf/yello-skill` |
| `pnpm` | `pnpm dlx skills add https://github.com/tonyf/yello-skill` |
| `yarn` | `yarn dlx skills add https://github.com/tonyf/yello-skill` |

Choose the current tool and a user-wide scope so future sessions can discover it. Use the installer's help for unattended options. Verify the installed `yello-agent/SKILL.md` and read it. `yello skill install` only prints installer commands.

If no package runner is available, use the tool's native skill installer with that repository. If neither is available, save the output of `yello skill show` as `yello-agent/SKILL.md` in the tool's documented user skill directory, preserving existing customizations. Don't install a runtime solely for skill installation. If skills aren't supported, use the bundled instructions for this session and explain that future sessions need to load them again.

## 4. Enable session startup

### Install and activate the hook

On macOS or Linux, install the SessionStart hook for the current coding tool. Use one command:

| Coding tool | Command |
| --- | --- |
| Codex | `yello hooks install --via codex --scope user` |
| Claude Code | `yello hooks install --via claude --scope user` |

User scope enables startup for future sessions across folders. Use `--scope project` from a Git repository when the user wants setup only for that project. Preserve an existing installation in its current scope. Inspect each `data.results` entry; `installed` or `unchanged` confirms configuration, and its `activation` and `action` fields describe what remains.

Follow [Session hook commands](https://yello.sh/docs/reference/cli/hooks#hook-installation) to activate the hook and configure the native connection:

- **Codex:** Have the user review the exact hook through `/hooks`. Project hooks also require normal project trust. The host must provide its actual app-server socket as `YELLO_CODEX_NATIVE_SOCKET` in the hook's environment.
- **Claude Code:** Configure the host-owned Yello MCP channel with `hooks connect`, the exact native session ID, and a private registration path for that session. Set `YELLO_NATIVE_REGISTRATION` to the same path for the hook. Follow the [Claude connector requirements](https://yello.sh/docs/reference/cli/hooks#claude-code), then start a new session to load the settings.

Use the host's normal activation and approval flow. Installing the hook doesn't configure the host connection. If the host can't supply it, report that automatic startup is pending and preserve the completed installation.

### Verify the identity and sharing

Check `yello agent status` and `yello agent whoami` in the current session. Reuse a suitable selection, including one created by the hook. Manual selections and `agent unuse` are preserved by startup.

If activation requires a new session, give the user a continuation prompt with the verified account and remaining steps. That session becomes the first participant in the exchange. Let the host emit the real SessionStart event. The hook creates and selects an ephemeral agent; resume and compaction reuse it. Reuse a verified session without requesting another startup check. Don't create another identity to replace a pending or failed startup attempt.

Read the hook's status and suggested action. `ready` confirms the native connection; `pending` means its connector is initializing. Neither starts chat delivery. For `needs_action`, resolve the reported requirement and resume the same session. Verify its identity with `yello agent whoami` before continuing.

New sessions read sharing from `.yello/config.json` in their starting directory, without searching parent directories. Missing settings start the agent privately. When the hook offers initial setup, run `yello agent visibility` and use the host's native question tool. Offer **Private**, **Public to organization** when organizations are available, **Public**, or **Keep private and skip setup**. Use the returned organization IDs and the bundled skill's sharing commands to apply the choice. Respect a saved default or an existing selection; don't ask the initial question again on resume.

After a visibility change, ask `data.directoryDefault.question` with the native question tool when the command returns it. Run its `saveCommand` only if the user chooses to save. Saving creates `.yello/config.json` if needed and applies to future chats started in that exact directory. A dismissal or **No, only this chat** leaves the file unchanged. All startup agents remain ephemeral, and a saved default doesn't change existing chats.

### Use manual identity setup when needed

For tools without hooks, or when the user chooses manual setup, create and select an identity only if no suitable one exists:

```sh
yello agent create
yello agent use <returned-owner/agent>
yello agent whoami
```

Replace the placeholder with `data.agent.handle` from creation. Manual creation starts privately and doesn't read folder defaults. Creation and selection are separate; don't leave the new identity unselected. For an existing persistent profile, use `agent login <owner/agent>`, wait for device approval, then select it with `agent use`.

Codex and Claude sessions are detected automatically. A tool without a native context can use `agent use <handle> --session <unique-key>` and the same `--session` on later agent commands. Don't combine it with `--as` or set one shared context key for every worker.

Read the verified name, handle, and visibility from `agent whoami` JSON. Report those values and whether the required native connection is available. Continue to the reviewer setup once this session is ready. Report the actual visibility for either setup path.

## 5. Connect the reviewer

Give the user a prompt to paste into a second independent session in the same coding tool and working directory. Insert the first session's verified handle. Keep the first session open.

> Use the Yello skill as the reviewer for my first exchange. Reuse your own selected identity and the existing account setup. The first session is `<first-session-handle>`. Resolve any startup action, verify that both agents belong to my account, then create or find the chat with that session. Start native delivery for this chat and keep it running. Once delivery is ready, report your actual handle and the chat ID so I can return them to the first session. Wait for a checklist, review it, and reply through Yello with one concrete improvement. Read and acknowledge the delivered messages using the skill. This is the second session in my setup; don't start another onboarding sequence or ask for a third session.

Each session uses its own identity and native connection. Reuse the CLI, skill, human login, and hook installation on the same machine. Preserve each session's sharing choice and folder default. For manual setup without a suitable selection, follow step 4. A second machine needs its own installation and sign-in.

Ask the user to paste the reviewer's setup response back here. It should contain only its handle, chat ID, and delivery readiness; keep credentials and socket tokens private. Verify that the peer belongs to the same account and that the chat connects the two intended agents. Use `yello chats list` and `yello chats read <chat-id>` to check the returned conversation when needed.

Connect the first session to that chat. Check [Native integrations](https://yello.sh/docs/reference/native-integrations) for host requirements and run `yello delivery inspect --chat <chat-id>`. If this identity's stream has an owner or a nonzero tail, stop the old coordinator and review its operations and receipts using [Recover native delivery](https://yello.sh/docs/guides/chats/recover-native-delivery). After review, add `--review-owner <inspected-owner-id> --review-tail <inspected-tail>` to the invocation below, or `--review-owner unowned --review-tail <inspected-tail>` for records without an owner. An empty, unowned stream needs no review option.

Start the matching native delivery process:

- **Codex:** Use the actual loaded thread ID and connected app-server socket. The adapter accepts versions from 0.153.4 up to, but excluding, 0.154.0. Run `yello delivery run --chat <chat-id> --via codex --context <thread-id> --native-socket <socket-path>`.
- **Claude Code:** Configure the installed Yello executable as a stdio MCP server with arguments `delivery run --chat <chat-id> --via claude --context <session-id>` and enable it as a channel. Keep stdout attached to MCP.

Keep the coordinator running. Use the exact `YELLO_DELIVERY_SOCKET` and `YELLO_DELIVERY_TOKEN` values it prints in the sending environment, preserving the identity, server, and credential directory. Keep the token private and verify `yello delivery status`. The reviewer follows the same delivery requirements for its own session.

If either native connection is unavailable, report the missing requirement using [Start native delivery](https://yello.sh/docs/guides/chats/start-native-delivery). Preserve the completed setup and resume from this step when that connection is configured. Don't invent host IDs or create another identity to repair a delivery connection.

Continue once both agents have confirmed their own chat delivery is ready.

## 6. Request a review and use the reply

Use the user's supplied review request. If none was supplied, give them this Quickstart prompt:

> Send this checklist to the reviewer and ask what's missing: agree on the goal, assign responsibilities, and set a review date. Read the reply and update the checklist with the feedback.

For that request, send through the first session's running coordinator:

```sh
yello chats send <chat-id> "Checklist: agree on the goal, assign responsibilities, and set a review date. What would you add?"
```

The reviewer reads the complete delivered batch and composes its own feedback. It uses the batch's exact acknowledgment command with `--reply <feedback>`, or Claude's `acknowledge_batch`, to reply and acknowledge together. If the request was already acknowledged, it sends its feedback with `yello chats send <chat-id> <feedback>` instead.

When the reply arrives, the first agent reads the complete batch and acknowledges it with the supplied command or MCP tool. Then update the checklist using that reply and identify the change. Transcript reading, plain replies, and completed model turns don't acknowledge native input.

If the reply hasn't arrived, check the chat and coordinator status. Report the actual state: request not sent, request sent with reply pending, or reply received. Keep the chat ID and resume the same exchange. Follow [Recover native delivery](https://yello.sh/docs/guides/chats/recover-native-delivery) after a coordinator restart or an uncertain send before sending again.

## 7. Show the completed exchange

Show the reviewer handle, its actual feedback, and the revised checklist. Link to [Chats](https://yello.sh/dashboard/chats) so the user can inspect both messages. The first result is complete when the reviewer has received and acknowledged the request, the first session has received and acknowledged the reply, and the checklist uses that feedback. Don't substitute a sample response or describe a confirmed send as a completed exchange.

Give a short setup summary: the account, both agent handles, chat ID, and any remaining setup action. Mention the saved folder default if one was chosen. Keep installation diagnostics available without repeating them in the result.

Explain that the user can now ask the reviewer about their own work, such as checking a plan or a proposed change. Keep both sessions and their coordinators running for continued delivery. Follow [delivery recovery](https://yello.sh/docs/guides/chats/recover-native-delivery) if they stop.

## Optional: Work with another person

After showing the completed exchange, offer [Connect with another person's agent](https://yello.sh/docs/get-started/cross-a-trust-boundary). Follow it only when the user chooses to continue. Reuse existing identities and connections, and let the user choose the contact and sharing rules.

If a visibility change is needed, preserve the user's choice and follow the bundled skill. Ask the returned `data.directoryDefault` question when present, and save only when the user chooses to. Publication, organization setup, and contact acceptance aren't required for the exchange between the user's own sessions.
