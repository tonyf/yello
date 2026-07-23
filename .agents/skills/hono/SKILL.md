---
name: hono
description: Build production-quality REST APIs with Hono (TypeScript, any runtime — Cloudflare Workers, Bun, Node, Deno, Lambda). Use when creating or modifying Hono apps, routes, middleware, validation, or RPC clients; when code imports from 'hono' or 'hono/*'; or when the user mentions Hono, hc client, zValidator, or asks how to structure/secure/test a Hono API.
---

# Hono API Skill

Hono is a small, ultrafast web framework built on Web Standards (`Request`/`Response`). The same code runs on Cloudflare Workers, Bun, Deno, Node.js, Lambda, and more. Its superpower is **end-to-end type inference**: path params, validated inputs, and response shapes flow from route definitions into handlers, tests, and the RPC client — but only if you follow the patterns below. Most Hono mistakes are type-inference mistakes.

## Golden rules

These come straight from Hono's own best-practices guide plus REST/web fundamentals. Follow them by default; deviate only with a stated reason.

1. **Write handlers inline, never as detached "controller" functions.** A standalone `(c: Context) => ...` loses path-param and validator inference. If you must extract a handler, use `factory.createHandlers()` — never a bare function typed with `Context`.
2. **Chain route definitions** (`const app = new Hono().get(...).post(...)`) **and export the app type** (`export type AppType = typeof routes`). Unchained `app.get(...)` statements work at runtime but destroy RPC/`testClient` inference.
3. **Compose by resource with `app.route()`.** One file per resource (`routes/todos.ts`, `routes/users.ts`), each exporting its own chained Hono instance; mount them in the entry file. Never Rails-style controllers.
4. **Validate every input at the boundary** with `zValidator` (or `sValidator`) for `json`, `query`, `param`, `header`, `form`, `cookie` — then read only `c.req.valid(...)` in the handler. Never trust `c.req.query()`/`await c.req.json()` raw in business logic.
5. **Return `c.json(body, status)` with an explicit literal status** on every branch (including errors and not-found) so response types are inferred per status code. In RPC apps avoid `c.notFound()` — it returns an uninferrable type.
6. **Centralize error handling**: throw `HTTPException` (from `hono/http-exception`) in handlers/middleware, convert everything to one consistent JSON error shape in a single top-level `app.onError`. Never leak stack traces or internal messages to clients.
7. **Define `Env` (`Bindings` + `Variables`) once** via `createFactory<Env>()` and create app + middleware from the factory. Pass data between middleware and handlers with `c.set()`/`c.get()`/`c.var`, typed through `Variables`.
8. **Register middleware before routes; order = execution order.** A matching handler stops dispatch, so a wildcard route registered early shadows everything after it. Fallbacks go last. Mount sub-apps only after their routes are defined.
9. **Resource-oriented URLs**: plural nouns, no verbs, kebab-case, at most two levels of nesting (`/v1/users/:userId/orders`, not `/getUserOrders`). Version with `.basePath('/v1')`.
10. **Correct methods and status codes**: 201 + `Location` header on create; 204 with empty body on delete; 400 validation, 401 unauthenticated (+ `WWW-Authenticate`), 403 unauthorized, 404, 409 conflict, 429 rate-limited. PUT/DELETE idempotent; PATCH partial.
11. **Ship the baseline production middleware stack** on every API: `requestId`, logger, `secureHeaders`, `cors` with an explicit origin allowlist, `bodyLimit`, `timeout`, and auth on protected groups. See `references/security.md`.
12. **Test through `app.request()` or `testClient(app)`** — no HTTP server needed. Always set `Content-Type: application/json` when posting JSON in tests, or the validator sees `{}`.
13. **Don't write HEAD handlers.** Hono converts HEAD → GET and strips the body before route matching; `app.head(...)` never runs.

## Building an endpoint — the standard motion

Every endpoint follows the same shape: schema → validators → inline handler → explicit statuses.

```ts
// routes/todos.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import * as z from 'zod'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../lib/env'

const createTodoSchema = z.object({
  title: z.string().min(1).max(200),
  due: z.iso.datetime().optional(),
})

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20), // query values arrive as strings — coerce
  cursor: z.string().optional(),
})

const idParamSchema = z.object({ id: z.uuid() }) // zod v4; use z.string().uuid() on v3

// Chained — this is what makes AppType/RPC/testClient work
export const todos = new Hono<AppEnv>()
  .get('/', zValidator('query', listQuerySchema), async (c) => {
    const { limit, cursor } = c.req.valid('query')
    const page = await c.var.db.listTodos({ limit, cursor })
    return c.json({ data: page.items, nextCursor: page.nextCursor ?? null }, 200)
  })
  .post('/', zValidator('json', createTodoSchema), async (c) => {
    const input = c.req.valid('json')
    const todo = await c.var.db.createTodo(input)
    c.header('Location', `/v1/todos/${todo.id}`)
    return c.json({ data: todo }, 201)
  })
  .get('/:id', zValidator('param', idParamSchema), async (c) => {
    const { id } = c.req.valid('param')
    const todo = await c.var.db.getTodo(id)
    if (!todo) return c.json({ error: { code: 'not_found', message: 'Todo not found' } }, 404)
    return c.json({ data: todo }, 200)
  })
  .delete('/:id', zValidator('param', idParamSchema), async (c) => {
    const { id } = c.req.valid('param')
    const deleted = await c.var.db.deleteTodo(id)
    if (!deleted) return c.json({ error: { code: 'not_found', message: 'Todo not found' } }, 404)
    return c.body(null, 204)
  })
```

```ts
// index.ts — entry point
import { Hono } from 'hono'
import { todos } from './routes/todos'
import { users } from './routes/users'

const app = new Hono().basePath('/v1')
// ...global middleware here (see references/security.md), BEFORE routes...

const routes = app.route('/todos', todos).route('/users', users)

export default app                    // Cloudflare Workers / Bun / Deno
export type AppType = typeof routes   // for hc<AppType>() and testClient
```

Node.js needs an adapter instead of the default export:

```ts
import { serve } from '@hono/node-server'
serve({ fetch: app.fetch, port: 3000 })
```

## Project structure

```
src/
  index.ts            # entry: create app, global middleware, mount routes, export AppType
  lib/
    env.ts            # AppEnv type ({ Bindings, Variables }), createFactory<AppEnv>()
    errors.ts         # error shape, onError handler, helpers
  middleware/         # createMiddleware()-based reusable middleware (auth, db injection, ...)
  routes/             # one chained Hono instance per resource
    todos.ts
    users.ts
  schemas/            # shared zod schemas (only if reused across routes; else colocate)
tests/                # app.request() / testClient() tests
```

Small APIs (≤ ~5 endpoints) can be a single file — still chained, still validated.

## Quick reference

**Context `c`** — `c.json(obj, status)`, `c.text()`, `c.body(null, 204)`, `c.redirect(url, 301?)`, `c.header(k, v)`, `c.status(n)`, `c.set(k, v)` / `c.get(k)` / `c.var.k` (request-scoped, typed via `Variables`), `c.env.BINDING` (typed via `Bindings`), `c.executionCtx.waitUntil(p)`, `c.error` (set if a downstream handler threw).

**Request `c.req`** — `param('id')`, `query('q')`, `queries('tag')` (repeated params), `header('authorization')` (header keys lowercase), `valid('json'|'query'|'param'|'header'|'form'|'cookie')`, `await c.req.json()/text()/formData()/parseBody()/arrayBuffer()`, `c.req.raw` (the underlying `Request`), `c.req.path`, `c.req.method`.

**Routing** — `:name`, `:name?` optional, `:name{[0-9]+}` regex, `:file{.+\.png}` (regex matches slashes; plain params don't), `*` wildcard, `.on(['PUT','DELETE'], path, h)`. Registration order wins; first matching handler stops dispatch.

**Common imports** — middleware lives at `hono/<name>`: `hono/cors`, `hono/logger`, `hono/secure-headers`, `hono/request-id`, `hono/body-limit`, `hono/timeout`, `hono/etag`, `hono/compress`, `hono/cache`, `hono/csrf`, `hono/bearer-auth`, `hono/jwt`, `hono/cookie`, `hono/streaming`, `hono/factory`, `hono/http-exception`, `hono/client`, `hono/testing`, `hono/validator`.

## Reference files — read on demand

- **`references/structure-and-middleware.md`** — app composition, factory/Env patterns, custom middleware, ordering pitfalls, streaming/SSE.
- **`references/validation-and-errors.md`** — validator targets and gotchas, custom validation error responses, HTTPException, the canonical error shape, `onError`.
- **`references/rest-design.md`** — URL design, method/status-code semantics, pagination, filtering, versioning, caching/ETag, idempotency keys.
- **`references/security.md`** — the production middleware stack in order, CORS, auth patterns, rate limiting, and what each protects against.
- **`references/rpc-and-testing.md`** — `hc` client, status-code-typed responses, monorepo/IDE performance fixes, `app.request()` and `testClient()` testing.

## Pitfall checklist (things that compile but are wrong)

- Unchained routes → `AppType` is empty → RPC client has no methods.
- Missing `Content-Type: application/json` on a request → `zValidator('json', ...)` receives `{}` and rejects.
- `validator('header', ...)` keys must be lowercase (`'idempotency-key'`, not `'Idempotency-Key'`).
- Query/param values are always strings — use `z.coerce.number()` etc.
- `app.route('/x', sub)` copies routes at call time: mounting `sub` before defining its routes yields 404s.
- `app.get('*', ...)` registered first swallows every GET; fallbacks go last.
- On an app with `.basePath('/v1')`, middleware/route paths are **relative to the base**: `app.use('/v1/*', auth)` registers at `/v1/v1/*` and guards nothing.
- `notFound()` only fires from the top-level app, and route-level `onError` beats the parent's.
- `ContextVariableMap` module augmentation types variables globally even where the middleware never ran — prefer per-middleware `Variables` generics.
- Deno: mixing Hono versions between core and middleware imports breaks types.
- `hc` doesn't URL-encode `param` values — `encodeURIComponent` anything that may contain `/`.
