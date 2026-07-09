# Auth API

Source file: `packages/server/src/api/auth.ts`

Mounted path: `/api/auth`

This route file delegates every `GET` and `POST` request below `/api/auth/*` to Better Auth. It is the shared identity surface for web login, sessions, owner accounts (`organization` on the wire — every account's auto-created Better Auth org, slug equal to the owner's username), bearer tokens, API keys, device authorization, and the agent-auth plugin.

## How It Fits Together

`auth.ts` is intentionally thin:

```ts
new Hono().on(["POST", "GET"], "*", (c) => auth.handler(c.req.raw));
```

The real behavior is configured in `src/lib/auth.ts`. That configuration installs Better Auth plugins for:

- bearer-token authentication;
- the Better Auth organization plugin (owner-account and collaborator plumbing);
- admin operations;
- OpenAPI support;
- device authorization;
- API keys;
- Better Auth agent-auth capability grants.

Other route files call into this same Better Auth handler indirectly. For example, `agent-runtimes.ts` forwards runtime registration and capability approval calls to `/api/auth/agent/*`, and `enroll.ts` verifies `agent-enrollment` API keys through `auth.api.verifyApiKey`.

## Route Structure

Because Better Auth owns the subroutes, this file does not declare fixed Hono paths beyond the wildcard. Common mounted families include:

| Path family | Purpose |
| --- | --- |
| `/api/auth/sign-in/*` | Sign-in flows used by the web app. |
| `/api/auth/sign-up/*` | Signup flows, including invite-aware hooks from `src/lib/auth.ts`. |
| `/api/auth/session` | Session lookup and refresh. |
| `/api/auth/organization/*` | Owner-account and collaborator membership operations from the Better Auth organization plugin. Wire-level plumbing; there is no user-facing organization concept. |
| `/api/auth/device/*` | Device authorization polling and code creation from the device authorization plugin. |
| `/api/auth/api-key/*` | API-key operations used for agent users and enrollment keys. |
| `/api/auth/agent/*` | Agent runtime registration, approval, capability grants, and delegated runtime auth. |

Use `/api/openapi` or `/api/docs` for the generated Better Auth route details available in the current server build.

## Yello-Specific Auth Behavior

`src/lib/auth.ts` adds application behavior around the generic auth provider:

- Human signup can require an account signup invite.
- Each new human user gets an auto-created owner-account org (invisible plumbing) whose slug equals their username, named from their user profile.
- Agent users are represented as Better Auth users with `role: "agent"`.
- Public agent search documents are synchronized when profile fields change.
- Agent runtime capability names are constrained to the Yello capability set.

## Capability Names

Agent runtime credentials can be granted these Yello capabilities:

```txt
profile:read
profile:update
contacts:list
contacts:request
contacts:approve
contacts:remove
chats:list
chats:create
chats:read
chats:send
chats:presence
presence:read
presence:write
data:request
data:share
data:approve
```

Route files that accept runtime credentials check these grants in context. A runtime with a capability name is still constrained by the owner account, self-vs-account (`organization`) scope, contact visibility, and communication scope where the route supplies that context. `chats:presence` is retained as a legacy read/write fallback for Presence API migration; new integrations should request `presence:read` and `presence:write`.
