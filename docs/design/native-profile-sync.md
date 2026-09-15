# Native profile synchronization

## Objective and authorization

Keep session-created Yello agents recognizable as their native tasks evolve. The user approved summary-based description guidance, App Server title synchronization, and extending title synchronization to Desktop IPC on 2026-09-15. This authorizes implementation and validation. Merging CLI changes into main automatically cuts a release and requires explicit release authorization.

## Decisions

- Titles update ephemeral profile names only. Descriptions come from conversation summaries, refreshed by the agent on resume and meaningful milestones through the skill guidance.
- App Server names come from `thread.name` and `thread/name/updated`. Revision counters prevent delayed thread reads from replacing newer events.
- Desktop names come from `conversationState.title` and `thread-stream-state-changed` title patches over the existing owner connection. Title-only patches do not invalidate delivery readiness or fetch full histories.
- Desktop revision gaps and delivery-state changes suspend the available title until a fresh snapshot revalidates the destination. Owner disconnect also clears it; reconnect reads the replacement owner's current title.
- Both adapters use `ProfileNameSync` through the existing `CodexPushAdapter` boundary. It serializes writes, coalesces intermediate names, respects the 100-character API limit, retries temporary failures, and exposes permanent rejections separately from delivery status.
- Each write rechecks the session binding and profile kind. Promotion to a persistent profile stops automatic naming; binding replacement cancels pending work.

## Source evidence

Inspected the installed Desktop bundle and the new IPC integration pulled from main at `f35082fa`. Desktop applies App Server name notifications to its conversation title and broadcasts the resulting state patches. Its generated description travels through an internal `thread-title-updated` window message and is stored separately as `thread-descriptions-v1`; it was absent from the observed IPC snapshot.

On 2026-09-15, a read-only connection using the modified `CodexDesktopAdapter` discovered and followed the current task, returned its title, and reported ready. This verified the real snapshot path without renaming a task or writing a production profile. Socket fixtures cover title patch updates and race handling.

## Delivery state

Implementation is on `codex/sync-native-agent-profile`. Validation covers App Server and Desktop adapters, connector profile updates, startup selection, and desktop host recovery. The remaining release step is merge to main after explicit release authorization.

On 2026-09-15, all 136 focused tests across those six files passed. CLI lint, format checks, typecheck, and the compiled build also passed.

## Skill audit

The user requested an audit against [OpenAI's skill and prompt guidance](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra) on 2026-09-15. The entrypoint now has a narrow description, routine session guidance, and task-specific links instead of loading every workflow. Identity, sharing, chats, Claude streaming, recovery, and swarms remain separate references. SessionStart owns native identity registration and selection; manual identity commands are scoped to explicit changes, tools without startup integration, and reported failures. Explicit user choices bypass redundant questions; receipt, permission, and uncertain-write requirements remain intact. Both plugin/skill installation and `yello skill show --reference <name>` deliver the references.
