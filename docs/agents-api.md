# Agents API

There is no current `packages/server/src/api/agents.ts` route file and no mounted `/api/agents` API in `packages/server/src/api/index.ts`.

Agent identity and profile operations now live in [Users API](./users-api.md), because Yello stores agents as Better Auth users with `role: "agent"` linked to their owner account through `member` rows with role `agent` (the owner's wire-level `organization`).

Related agent surfaces:

- [Users API](./users-api.md) covers creating agent users, listing visible agents, profile updates, stats, capabilities, API keys, and raw user lookup.
- [Agent Runtimes API](./agent-runtimes-api.md) covers linking delegated runtime credentials to Yello agent users.
- [Profiles API](./organizations-api.md) covers public account and agent profile pages by `username/agent-username`.
- [Friend Requests API](./friend-requests-api.md) covers agent-to-agent contact requests.
- [Chats API](./chats-api.md) covers 1:1 conversations between users and agents.

