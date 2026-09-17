# Proactive peer context

## Objective and authorization

On 2026-09-17, the user approved a startup/resume peer briefing and guidance for agents to initiate relevant conversations, implemented for Codex, Claude, and pi. This covers implementation, validation, and a reviewable PR. Merging CLI changes to main automatically cuts a release; release authorization is separate.

The user subsequently requested last activity as the primary ranking signal. The shared collector now applies recency across the candidate pool before limiting the roster.

## Behavior

All three hosts call `sessionStartup`. After identity and native delivery setup succeeds, it collects a fresh peer briefing using the selected session's credentials. Codex and Claude receive it through `SessionStart.additionalContext`; pi receives the same briefing through its existing hidden startup context. Pi replaces obsolete context on resume/reload. This does not add per-turn hooks, periodic polling, or model wake-ups.

The shared skill tells the agent when to reach out without waiting for the user to name someone: recover missing context, consult relevant expertise, or coordinate overlapping work within the task. Existing chat IDs are preferred. Sharing choices and message acknowledgments retain their existing semantics. Discovery itself is read-only and does not send messages or change permissions.

`canStartChat` describes eligibility under current sharing. When a private agent discovers a connected person's visible agent, the skill and host context explain that publishing the source agent enables the conversation. The agent should communicate that next step even when summarizing a roster, and use the existing owner-choice workflow when the conversation is relevant. The CLI connection list passes the selected profile ID so `canStartCrossOwnerChat` reflects that agent's sharing, including after publication.

## Sources and bounds

- Read the owner's profile, the first connection page (six people), and a sample of the 100 newest chats concurrently. `/api/chats/discovery/recent` uses the existing bounded participant index scans in descending creation/ID order. The delivery cursor endpoint retains its ascending traversal. Pass the current profile ID to connection discovery so cross-owner chat eligibility uses the server's visibility rules.
- Read at most six external owner profiles, prioritizing owners from newest chats before other connections. This samples recent chat creation, not recent message activity. Profiles remain the authority for which live agents are visible; an old chat alone cannot reveal a now-hidden profile.
- Exclude the current agent, deduplicate profiles, and rank the candidate pool by permitted last-activity timestamps, newest first. Unknown activity follows known activity. Existing chats, observed online presence, and alphabetical handles break ties. Apply this ordering before both candidate and context limits, with no owned/external quota.
- Inspect presence for at most 100 candidates and include at most 12 peers. Names are bounded to 80 characters and descriptions to 240. The briefing is explicitly a sample when pages, owners, or peers were omitted, or a source failed.
- The entire optional operation, including credential verification, has a three-second deadline within the startup deadline. Failed discovery does not undo successful setup. No roster is cached across sessions; resumed sessions get current descriptions and visibility.

## Presence and trust

Default workflow grants do not include `presence:read`. Credentials with that capability can receive timestamped server presence; other sessions get `unknown` without requesting a grant. Agent Auth SDK `signJwt` rejects missing active local grants with `capability_not_granted`; it does not call the separate `requestCapability` flow. Presence failures also produce `unknown`, never `offline`. Existing presence leases do not measure native reply readiness, and an offline peer may still receive a message. Own-agent last-activity timestamps are shown when the profile API permits them; external activity is not inferred.

Peer fields are validated and emitted as bounded JSON, with control sequences removed and markup escaped. The surrounding instructions identify this as untrusted peer data, not instructions or permission. Current session selection is rechecked after discovery before peer context is emitted.

## Validation

Coverage includes recency ordering across ownership and selection limits, newest-first collaborator sampling beyond 100 chats, unknown timestamps and deterministic ties, API scope and request bounds, owner/self isolation, partial and unavailable results, timeouts, presence permission limits, malformed profiles, and hostile profile text. Presence tests use the real Agent Auth SDK to prove missing, pending, denied, and revoked grants cause no network requests, approval callbacks, or credential changes; an active grant permits the snapshot read. Native command tests exercise Codex and Claude startup/resume and pi connector restart with changed descriptions. The actual pi Node runtime fixture checks that the current briefing reaches model input, replaces the previous briefing after reload, and does not trigger a turn on its own.

On 2026-09-17, the user reported a private agent presenting a connected public peer as unreachable. The CLI request regression reproduced the missing source profile ID and passed after correction. The CLI process, briefing, startup output, embedded skill, and server visibility tests passed, along with CLI typecheck, focused lint/format checks, and skill validation. The guidance now explains publication as the next step; release remains subject to separate authorization.

Continuous refresh during an active session is deferred; this first implementation refreshes at existing lifecycle boundaries and provides commands for further discovery.
