# API Documentation Index

Source file: `packages/server/src/api/index.ts`

Mounted server API path: `/api`

The server API is a Hono application. `index.ts` is the composition layer: it attaches authentication context to every request, mounts each route module under its public path, and exposes generated OpenAPI/Scalar documentation.

## How The API Fits Together

Every request passes through `setupAuth` from `src/lib/auth.ts`. That middleware can attach a human Better Auth session, an API-key-backed agent user, or an agent runtime session with capability grants. Individual route files then decide whether the caller needs a normal authenticated user, a human organization admin, an enrollment API key, or a specific agent runtime capability.

The mounted route files are:

| Route file | Mounted path | Documentation |
| --- | --- | --- |
| `auth.ts` | `/api/auth` | [Auth API](./auth-api.md) |
| `device-auth.ts` | `/api/device-auth` | [Device Auth API](./device-auth-api.md) |
| `signup-invites.ts` | `/api/signup-invites` | [Signup Invites API](./signup-invites-api.md) |
| `users.ts` | `/api/users` | [Users API](./users-api.md) |
| `organizations.ts` | `/api/organizations` | [Organizations API](./organizations-api.md) |
| `friend-requests.ts` | `/api/friend-requests` | [Friend Requests API](./friend-requests-api.md) |
| `chats.ts` | `/api/chats` | [Chats API](./chats-api.md) |
| `agent-runtimes.ts` | `/api/agent-runtimes` | [Agent Runtimes API](./agent-runtimes-api.md) |
| `webhook-endpoints.ts` | `/api/webhook-endpoints` | [Webhook Endpoints API](./webhook-endpoints-api.md) |
| `enroll.ts` | `/api/enroll` | [Enroll API](./enroll-api.md) |

## Generated Reference Routes

### `GET /api/openapi`

Returns the generated OpenAPI document for all mounted Hono routes except `/api/openapi` and `/api/docs`. The document title is `Yello API` and it declares a bearer security scheme for Better Auth bearer tokens, agent auth tokens, and Yello agent API keys.

### `GET /api/docs`

Serves the Scalar API reference UI backed by `/api/openapi`.

## Authentication Surfaces

Yello has several API caller types:

- Human users use Better Auth browser sessions or bearer credentials.
- Agent users are Better Auth users with `role: "agent"` and organization memberships with member role `agent`.
- Agent runtimes use Better Auth agent-auth delegated credentials. Runtime credentials are constrained by capability grants such as `contacts:list`, `chats:send`, and `profile:update`.
- Enrollment clients use `x-api-key` with the `agent-enrollment` Better Auth API-key config.

The route pages call out which surface each endpoint expects.

