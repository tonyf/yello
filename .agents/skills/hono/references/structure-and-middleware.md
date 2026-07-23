# Structure, Composition & Middleware

## Env: define once with a factory

`Env` has two halves: `Bindings` (runtime-injected config/resources — Cloudflare bindings, env vars) and `Variables` (request-scoped values you `c.set()`). Define it once and derive everything from a factory so you never repeat generics:

```ts
// lib/env.ts
import { createFactory } from 'hono/factory'

export type AppEnv = {
  Bindings: {
    DB: D1Database          // or whatever your runtime provides
    JWT_SECRET: string
  }
  Variables: {
    requestId: string
    user?: { id: string; role: 'admin' | 'member' }
    db: Database            // injected client, set by middleware
  }
}

export const factory = createFactory<AppEnv>()
```

```ts
// everywhere else
const app = factory.createApp()                       // Hono<AppEnv>
const mw = factory.createMiddleware(async (c, next) => { ... })  // typed c
```

`createFactory` also accepts `initApp` to attach always-on setup middleware (e.g. constructing a DB client from `c.env` and `c.set('db', ...)`) so every `factory.createApp()` comes pre-wired:

```ts
export const factory = createFactory<AppEnv>({
  initApp: (app) => {
    app.use(async (c, next) => {
      c.set('db', makeDb(c.env.DB))
      await next()
    })
  },
})
```

## Composing sub-apps

`app.route(path, subApp)` mounts a sub-app under a prefix. Sub-app paths are relative — a sub-app's `.get('/')` becomes `GET /todos` when mounted at `/todos`.

```ts
const routes = app
  .route('/todos', todos)
  .route('/users', users)
export type AppType = typeof routes
```

Ordering trap: `route()` copies the sub-app's routes **at call time**.

```ts
app.route('/two', two)      // two has no routes yet
two.route('/three', three)  // too late — GET /two/three/hi → 404
```

Always fully define (or import) a sub-app before mounting it.

Other composition tools:
- `.basePath('/v1')` — prefix every route on that instance; good for API versioning.
- `app.mount('/other', otherFrameworkHandler)` — mount non-Hono fetch-style handlers.
- Multi-tenant / host-based routing: pass a custom `getPath` to the `Hono` constructor to fold hostname or `Host` header into the matched path.
- `new Hono({ strict: false })` treats `/hello` and `/hello/` the same (default `strict: true` distinguishes them). For public APIs, either keep strict and be consistent, or use `trimTrailingSlash()` from `hono/trailing-slash`.

## Extracting handlers without losing types

Inline is the default. When a handler must live elsewhere (shared between routes, or the file is getting long), use the factory — never a bare `(c: Context) => ...`:

```ts
const handlers = factory.createHandlers(
  zValidator('json', schema),
  (c) => c.json({ data: c.req.valid('json') }, 201)
)
app.post('/things', ...handlers)
```

Note: `createHandlers` preserves handler-internal types but the route path is still supplied at `app.post(...)`, so `c.req.param()` inside can't know the path params — keep param-reading handlers inline or validate `param` explicitly.

## Custom middleware

Middleware signature: `async (c, next) => { ...before; await next(); ...after }`. Return a `Response` to short-circuit; return nothing after `await next()` to pass through. `next()` never throws — Hono catches downstream errors and routes them to `onError`, then continues unwinding, so no try/catch around `next()` is needed. Inspect `c.error` after `next()` if you need to react to failures (e.g. logging).

```ts
import { createMiddleware } from 'hono/factory'

// Parameterized middleware = function returning createMiddleware
export const requireRole = (role: 'admin' | 'member') =>
  createMiddleware<AppEnv>(async (c, next) => {
    const user = c.var.user
    if (!user) throw new HTTPException(401, { message: 'Authentication required' })
    if (user.role !== role) throw new HTTPException(403, { message: 'Insufficient permissions' })
    await next()
  })
```

Middleware that `c.set()`s a value should declare it in its own `Variables` generic; chained `.use()` calls **accumulate** those types, so downstream handlers see the union of everything set upstream:

```ts
const app = new Hono()
  .use(authMiddleware)   // Variables: { user: User }
  .use(dbMiddleware)     // Variables: { db: Db }
  .get('/', (c) => c.json({ user: c.var.user }))  // both typed
```

Avoid `declare module 'hono' { interface ContextVariableMap }` for middleware-set values: it types the variable on **every** context globally, including handlers where the middleware never ran, hiding real `undefined` bugs. Reserve it only for variables set by truly app-wide middleware.

To configure middleware from runtime env (e.g. CORS origin from a binding), wrap it:

```ts
app.use('*', async (c, next) => cors({ origin: c.env.CORS_ORIGIN })(c, next))
```

## Execution order

Onion model: middleware registered first runs first on the way in and last on the way out.

```
logger before → auth before → handler → auth after → logger after
```

Rules of thumb:
- Global middleware (`app.use(...)`) before any route registration.
- Scope middleware with paths/methods: `app.use('/admin/*', auth)`, `app.post('/api/*', csrf())`.
- First matching **handler** ends dispatch — fallback/catch-all routes go last.
- Response post-processing (headers, timing) goes after `await next()`; you can even replace `c.res` there.

## HEAD requests

Hono rewrites HEAD → GET before route matching and strips the body. `app.head(...)` and `app.on('HEAD', ...)` handlers never execute. If HEAD needs to skip an expensive body computation, detect it in middleware:

```ts
app.use('/reports/*', async (c, next) => {
  await next()
  if (c.req.method === 'HEAD') c.res = new Response(null, c.res)
})
```

## Streaming & SSE

```ts
import { streamText, streamSSE } from 'hono/streaming'

app.get('/events', (c) =>
  streamSSE(c, async (stream) => {
    stream.onAbort(() => {/* cleanup */})
    for await (const event of source) {
      await stream.writeSSE({ data: JSON.stringify(event), event: 'update', id: event.id })
    }
  })
)
```

Always register `stream.onAbort` for cleanup, and remember streamed responses bypass most body-transforming middleware (compression skips streams on some runtimes).

## Runtime entry points

| Runtime | Entry |
| --- | --- |
| Cloudflare Workers / Deno | `export default app` |
| Bun | `export default { port: 3000, fetch: app.fetch }` |
| Node.js | `import { serve } from '@hono/node-server'; serve({ fetch: app.fetch, port: 3000 })` |
| AWS Lambda | `import { handle } from 'hono/aws-lambda'; export const handler = handle(app)` |
| Vercel | `import { handle } from 'hono/vercel'; export const GET = handle(app)` (etc.) |

Router presets: default `hono` import is right for almost everything (long-lived servers and isolate platforms). `hono/quick` only for environments that re-initialize per request; `hono/tiny` for extreme size constraints.
