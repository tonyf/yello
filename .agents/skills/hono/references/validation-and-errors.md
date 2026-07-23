# Validation & Error Handling

## Validators

Prefer `@hono/zod-validator` (`zValidator`) or, to stay library-agnostic, `@hono/standard-validator` (`sValidator`, works with Zod / Valibot / ArkType via Standard Schema). Hono's bare `validator` from `hono/validator` is the low-level escape hatch.

Targets: `json`, `form`, `query`, `param`, `header`, `cookie`. Chain several on one route; each becomes available via `c.req.valid(target)`:

```ts
app.put(
  '/todos/:id',
  zValidator('param', z.object({ id: z.string().uuid() })),
  zValidator('json', updateSchema),
  async (c) => {
    const { id } = c.req.valid('param')
    const input = c.req.valid('json')   // both fully typed
    ...
  }
)
```

### Gotchas

- **`json`/`form` targets require a matching `Content-Type` header.** Without it the body isn't parsed and the validator receives `{}`. This bites hardest in tests — always send `headers: { 'Content-Type': 'application/json' }` with `app.request()`.
- **`header` keys must be lowercase**: validate `value['idempotency-key']`, never `value['Idempotency-Key']`.
- **`query` and `param` values are strings.** Use `z.coerce.number()`, `z.coerce.boolean()` carefully (`z.coerce.boolean()` treats any non-empty string as true — prefer `z.enum(['true','false']).transform(v => v === 'true')` for real booleans), and `.default()` for optional-with-default.
- Repeated query params (`?tag=a&tag=b`): read with `c.req.queries('tag')`, or validate with `z.array(...)` — zValidator maps repeated keys to arrays.
- Validate params even though routing constrains them (`z.string().uuid()` beats `:id` matching anything) — it turns garbage into a clean 400 instead of a DB miss.
- **Strip unknown fields.** Zod objects strip by default; never use `.passthrough()` on write endpoints (mass-assignment risk). Define separate create/update schemas rather than reusing a DB entity schema.

### Custom validation error responses

By default zValidator returns a 400 with Zod's raw error. For a consistent API error shape, pass a hook (third argument):

```ts
const validate = <T extends z.ZodType>(target: 'json' | 'query' | 'param', schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: 'Request validation failed',
            details: result.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
        },
        400
      )
    }
  })
```

Wrap this once in `lib/validate.ts` and use it everywhere so all validation failures look identical.

## One error shape, everywhere

Pick a single JSON error envelope and use it for validation failures, HTTPExceptions, not-found, and unexpected errors alike. A good minimal shape (or use RFC 9457 `application/problem+json` if the org standardizes on it):

```jsonc
{
  "error": {
    "code": "not_found",          // stable, machine-readable snake_case code
    "message": "Todo not found",  // human-readable, safe to show
    "details": [ ... ],           // optional, e.g. per-field validation issues
    "requestId": "req_abc123"     // correlate with logs
  }
}
```

Rules:
- `code` is part of your API contract — document it, never rename casually.
- `message` must never contain stack traces, SQL, file paths, or dependency error text.
- Include the request id so users can report failures you can find in logs.

## HTTPException

Throw `HTTPException` from handlers, middleware, and service code called by handlers; let `onError` render it:

```ts
import { HTTPException } from 'hono/http-exception'

throw new HTTPException(401, { message: 'Invalid or expired token' })
throw new HTTPException(403, { message: 'You do not own this resource', cause: { userId, resourceId } })

// Full control over the response (e.g. auth challenge headers):
throw new HTTPException(401, {
  res: new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'Token required' } }), {
    headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"', 'Content-Type': 'application/json' },
  }),
})
```

Use `cause` to attach internal debugging context — it reaches your logs via `onError`, not the client.

**RPC caveat:** thrown HTTPExceptions are invisible to RPC type inference. On routes consumed via `hc`, prefer `return c.json({ error: ... }, 404)` with literal status codes for *expected* error branches (not-found, conflict), and reserve `throw` for auth failures and truly exceptional paths (optionally typed globally with `ApplyGlobalResponse` — see `rpc-and-testing.md`).

## Central onError + notFound

```ts
// lib/errors.ts
import type { ErrorHandler, NotFoundHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'

export const onError: ErrorHandler<AppEnv> = (err, c) => {
  const requestId = c.get('requestId')

  if (err instanceof HTTPException) {
    // Preserve custom responses (e.g. WWW-Authenticate) if one was attached
    if (err.res) return err.getResponse()
    return c.json(
      { error: { code: codeForStatus(err.status), message: err.message, requestId } },
      err.status
    )
  }

  console.error(`[${requestId}] unhandled`, err) // structured logger in real apps
  return c.json(
    { error: { code: 'internal_error', message: 'An unexpected error occurred', requestId } },
    500
  )
}

export const notFound: NotFoundHandler<AppEnv> = (c) =>
  c.json({ error: { code: 'not_found', message: `Route not found: ${c.req.method} ${c.req.path}` } }, 404)
```

```ts
// index.ts
app.onError(onError)
app.notFound(notFound)
```

Placement facts:
- `notFound` only fires from the **top-level** app; setting it on sub-apps does nothing for unmatched routes.
- If a sub-app defines its own `onError`, it takes priority over the parent's for its routes.
- `HTTPException.getResponse()` ignores headers already set on the context — re-apply anything you need (like the request id header) when building error responses.
- After `await next()` in middleware, `c.error` holds any error a downstream handler threw — useful for logging/metrics middleware without owning the response.
