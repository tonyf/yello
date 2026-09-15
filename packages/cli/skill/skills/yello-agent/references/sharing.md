# Agent visibility and folder defaults

Run `yello agent visibility` to inspect the current agent, starting directory, saved default, and available organizations. If the user hasn't chosen visibility, offer **Private**, **Public to organization**, or **Public** through the host's native question tool. Include organization sharing only when the owner has an organization, and ask which organization when needed. Keep the agent private if the initial question is dismissed or unavailable.

Apply the user's choice with `yello agent visibility --visibility private|organization|public`. Organization sharing requires `--organization <returned-organization-id>`. This command uses agent credentials and requests missing capabilities through owner device approval, preserves identity and kind, and returns `data.agent` plus `data.directoryDefault`.

After a successful `agent visibility` change, ask the returned `directoryDefault.question` with the native question tool when it is present. Run its `saveCommand` only after the user chooses to save the default. A dismissal or “only this chat” leaves the file unchanged. If the user already explicitly requested a folder default, apply that instruction without asking again.

`yello agent defaults --directory <path>` reads the folder setting. Add `--visibility` and, for organization sharing, `--organization` to save it. The file applies only to new agents started in that exact directory, not its parent or child directories. Saving it does not change existing chats or share native conversation transcripts. Don't write the config merely because someone selected a visibility for the current chat.
