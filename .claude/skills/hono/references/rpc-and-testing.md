# RPC Client & Testing

## RPC: type-safe client from server types

The server exports its route types; the client imports **only the type** (no server code in the bundle):

```ts
// server — chaining is mandatory for inference
const routes = app.route('/todos', todos).route('/users', users)
export type AppType = typeof routes

// client
import { hc } from 'hono/client'
import type { AppType } from '../server'

const client = hc<AppType>('https://api.example.com/', {
  headers: { Authorization: `Bearer ${token}` },   // common headers
  init: { credentials: 'include' },                // send cookies if needed
})

const res = await client.v1.todos.$post({ json: { title: 'Ship it' } })
if (res.ok) {
  const { data } = await res.json()   // typed from the 201 branch
}
```

Requirements and behaviors:

- `"strict": true` in tsconfig on **both** sides; identical Hono versions on both sides (mismatch → "type instantiation is excessively deep").
- Path params: `client.todos[':id'].$get({ param: { id: '123' } })` — param and query values are passed as **strings**. `hc` does not URL-encode params; `encodeURIComponent` values that could contain `/`.
- Every `c.json(body, status)` literal status becomes a discriminated response type: `if (res.status === 404)` narrows `await res.json()` to that branch's shape.
- Avoid `c.notFound()` on RPC routes — the client infers `unknown`. Either return `c.json({...}, 404)` or augment `NotFoundResponse` via `declare module 'hono'`.
- Global errors (from `onError`) aren't inferred; merge them in with `ApplyGlobalResponse<typeof app, { 500: { json: { error: ... } } }>` from `hono/client`.
- `$url()` / `$path()` build typed URLs/paths (e.g. SWR/React Query cache keys). `$url()` needs an absolute base URL.
- Utilities: `InferRequestType<typeof client.todos.$post>`, `InferResponseType<..., 200>`, and `parseResponse()` (throws `DetailedError` on non-ok, auto-parses by content type).

### IDE/type performance in larger apps

Type instantiation across many routes slows `tsserver`. Mitigations, in order of preference:

1. **Precompile the client** in a shared package (best for monorepos):
   ```ts
   export type Client = ReturnType<typeof hc<AppType>>
   export const hcWithType = (...args: Parameters<typeof hc>): Client => hc<AppType>(...args)
   ```
   Build this with `tsc` so consumers use the pre-computed type.
2. Split clients per sub-app (`hc<typeof todosApp>('/v1/todos')`) instead of one giant `AppType`.
3. TypeScript project references between backend and frontend packages.

## Testing

No HTTP server, no port, no supertest. Two styles:

### `app.request()` — plain fetch-style

```ts
import { describe, it, expect } from 'vitest'
import app from '../src/index'

it('creates a todo', async () => {
  const res = await app.request('/v1/todos', {
    method: 'POST',
    body: JSON.stringify({ title: 'Test' }),
    headers: { 'Content-Type': 'application/json' },  // REQUIRED or zValidator('json') sees {}
  })
  expect(res.status).toBe(201)
  expect(res.headers.get('Location')).toMatch(/\/v1\/todos\//)
  const body = await res.json()
  expect(body.data.title).toBe('Test')
})

it('rejects invalid input with the standard error shape', async () => {
  const res = await app.request('/v1/todos', {
    method: 'POST',
    body: JSON.stringify({}),
    headers: { 'Content-Type': 'application/json' },
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.code).toBe('validation_error')
})
```

Mock the environment (bindings/env vars) via the **third argument**:

```ts
const MOCK_ENV = { DB: mockDb, JWT_SECRET: 'test-secret' }
const res = await app.request('/v1/todos', {}, MOCK_ENV)
```

On Cloudflare Workers, prefer Vitest with `@cloudflare/vitest-pool-workers` for real binding emulation.

### `testClient()` — typed RPC-style tests

```ts
import { testClient } from 'hono/testing'

const client = testClient(app, MOCK_ENV)
const res = await client.v1.todos.$get({ query: { limit: '10' } })
expect(res.status).toBe(200)
```

Same inference rule as `hc`: **only works on chained apps**. Second argument mocks env; per-call second argument takes `headers` / `init`.

### What to test on every API

- Happy path per endpoint (status, body shape, `Location` on 201).
- Validation failures return 400 with your standard error envelope.
- Auth: 401 without a token, 403 for wrong role, and cross-tenant access returns 404/403 (object-level authz).
- `onError` path: a route that throws yields your generic 500 shape with no internals leaked.
- Unmatched routes return your custom `notFound` shape.
