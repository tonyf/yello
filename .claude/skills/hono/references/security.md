# Security & Production Middleware Stack

## The baseline stack, in order

Order matters (onion model — first registered wraps everything). This is a sensible default for a JSON API; register all of it **before** any routes:

```ts
import { requestId } from 'hono/request-id'
import { logger } from 'hono/logger'
import { secureHeaders } from 'hono/secure-headers'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import { timeout } from 'hono/timeout'
import { HTTPException } from 'hono/http-exception'

const app = new Hono<AppEnv>().basePath('/v1')

app.use(requestId())          // 1. correlation id first, so everything downstream can log it
app.use(logger())             //    swap for a structured logger in production
app.use(async (c, next) => {  // 2. echo the id on every response
  await next()
  c.res.headers.set('X-Request-Id', c.get('requestId'))
})
app.use(secureHeaders())      // 3. X-Content-Type-Options, X-Frame-Options, etc.
app.use('*', cors({           // 4. explicit allowlist — never '*' with credentials
  origin: ['https://app.example.com'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  exposeHeaders: ['X-Request-Id'],
  maxAge: 86400,
  credentials: true,
}))
app.use(bodyLimit({           // 5. reject oversized payloads before parsing
  maxSize: 1 * 1024 * 1024,   // 1 MB — size to your actual needs
  onError: (c) => c.json({ error: { code: 'payload_too_large', message: 'Request body too large' } }, 413),
}))
app.use(timeout(30_000, () => // 6. bound request duration
  new HTTPException(504, { message: 'Request timed out' })
))
// 7. auth on protected groups only (see below), then routes
```

Also worth adding depending on context: `etag()` (GET-heavy APIs), `compress()` (Node/Bun/Deno — Cloudflare compresses at the edge already), `csrf()` (only if you serve browser form/cookie-based sessions; irrelevant for pure Bearer-token APIs), `ipRestriction` (internal/admin surfaces), `cache()` (edge caching of public GETs).

## Authentication

Scope auth middleware to the groups that need it; keep health checks and docs public.

> **basePath trap (verified):** on an app created with `.basePath('/v1')`, middleware paths are **relative to the base**. `app.use('/v1/*', auth)` registers at `/v1/v1/*` and protects nothing. Scope to the relative path (`'/todos/*'`) or `'*'`.

**Bearer token with custom verification** (most common for first-party APIs). Pass your `Env` as a generic so `c.set('user', ...)` typechecks inside `verifyToken`:

```ts
import { bearerAuth } from 'hono/bearer-auth'

app.use('/todos/*', bearerAuth<AppEnv>({
  verifyToken: async (token, c) => {
    const user = await verifySession(token, c.env)
    if (!user) return false
    c.set('user', user)
    return true
  },
}))
```

**JWT** (`hono/jwt` middleware verifies and puts claims on `c.get('jwtPayload')`):

```ts
import { jwt } from 'hono/jwt'
app.use('/todos/*', (c, next) => jwt({ secret: c.env.JWT_SECRET })(c, next))
```

Rules:
- 401 (unauthenticated, with `WWW-Authenticate`) vs 403 (authenticated, forbidden) — don't conflate.
- Enforce **object-level authorization in every handler** — checking "logged in" at the middleware layer does not check "owns this resource" (BOLA is the #1 API vulnerability). Filter queries by the authenticated principal, don't fetch-then-compare when avoidable.
- Never log tokens, cookies, or `Authorization` headers.
- Secrets come from `c.env` / platform secrets, never literals — and validate at startup where the runtime allows.

Cookie-based sessions: use `getSignedCookie`/`setSignedCookie` from `hono/cookie` with `HttpOnly`, `Secure`, `SameSite=Lax|Strict`, and add `csrf()` middleware.

## Rate limiting

No built-in middleware; options by runtime: `hono-rate-limiter` (community, pluggable stores), Cloudflare's own rate-limiting bindings / Durable Objects, Redis-backed counters on Node. Whatever you use: key by principal (user id / API key) not just IP, return 429 with `Retry-After`, and rate-limit auth endpoints far more aggressively than the rest.

## Input & output hardening

- All input through validators (see `validation-and-errors.md`); schemas strip unknown fields → no mass assignment.
- Parameterized queries only; never interpolate request data into SQL/shell/paths.
- Don't reflect request data into error messages verbatim (log it instead) — avoids injection into logs/clients.
- Response shape is an allowlist too: map DB entities to explicit response objects; never `c.json(dbRow)` with password hashes/internal columns along for the ride.
- Generic 500 body for unexpected errors; details go to logs keyed by request id (see `onError` in `validation-and-errors.md`).
- 404 instead of 403 for other tenants' resources when existence itself is sensitive.

## Checklist

- [ ] requestId + response header + in error bodies
- [ ] secureHeaders
- [ ] CORS: explicit origins, minimal headers/methods
- [ ] bodyLimit sized to real payloads
- [ ] timeout bound
- [ ] auth scoped to protected groups; 401 vs 403 correct; object-level authz in handlers
- [ ] rate limiting keyed by principal; 429 + Retry-After
- [ ] all inputs validated; all outputs explicitly mapped
- [ ] no secrets/tokens/PII in logs or error responses
- [ ] HTTPS-only cookies (if any) + csrf() for cookie auth
