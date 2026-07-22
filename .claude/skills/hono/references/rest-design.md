# REST API Design

Framework-agnostic REST/HTTP conventions, with the Hono-specific way to implement each.

## URLs

- **Plural nouns for collections**, ids for members: `/todos`, `/todos/:id`. No verbs (`/todos/search` is acceptable for genuinely non-CRUD reads; `/getTodos` never is).
- Kebab-case path segments, camelCase or snake_case (pick one) for query params and JSON fields — consistently.
- Nest at most one relationship deep: `/users/:userId/orders` is fine; `/users/:userId/orders/:orderId/items/:itemId` is not — promote `orders` to a top level once it has its own id.
- Actions that don't map to CRUD: model as sub-resources or state transitions — `POST /orders/:id/cancellation` or `POST /orders/:id/cancel` (verb-as-final-segment is the pragmatic exception; be consistent).
- Version in the path via `new Hono().basePath('/v1')`. Breaking changes → new version; additive changes (new fields, new endpoints) don't need one. Never remove/rename response fields within a version.

## Methods & status codes

| Operation | Method | Success | Notes |
| --- | --- | --- | --- |
| List | GET /todos | 200 | Never a body-modifying side effect |
| Read | GET /todos/:id | 200 | 404 if missing |
| Create | POST /todos | 201 + `Location` header | Return the created resource |
| Full replace | PUT /todos/:id | 200 | Idempotent; requires the complete representation |
| Partial update | PATCH /todos/:id | 200 | Send only changed fields |
| Delete | DELETE /todos/:id | 204, empty body | Idempotent from the client's view — deleting twice is still "gone"; 404 on the second call is acceptable but 204 is friendlier |

In Hono: `c.header('Location', url)` before `return c.json(body, 201)`; `return c.body(null, 204)` for empty responses.

Error codes — use the most specific one:

- **400** malformed/invalid request (validation failures).
- **401** not authenticated — include a `WWW-Authenticate` header.
- **403** authenticated but not allowed. Return 404 instead when even revealing existence leaks data (other tenants' resources).
- **404** no such resource/route.
- **405** wrong method on a real path (Hono returns 404 by default; add an `app.all` fallback per resource if you care).
- **409** state conflict (duplicate unique key, edit conflict, invalid state transition).
- **422** semantically invalid despite being well-formed — optional; many APIs fold this into 400. Pick one and stick to it.
- **429** rate limited — include `Retry-After`.
- **500** your bug. Log it with the request id; tell the client nothing specific.
- **503** dependency down / maintenance — include `Retry-After` when known.

Remember: in RPC-consumed apps, every one of these that a handler returns should be a literal in `c.json(body, status)` so clients get discriminated types.

## Response envelopes

Be consistent; either bare resources or a thin envelope, never a mix. A thin envelope wears well:

```jsonc
// single:      { "data": { ... } }
// collection:  { "data": [ ... ], "nextCursor": "abc" | null }
// error:       { "error": { "code", "message", ... } }   // see validation-and-errors.md
```

Dates as ISO 8601 UTC strings (`2026-07-22T10:00:00Z`). Ids as strings (even if numeric in the DB). Money as integer minor units or decimal strings — never floats.

## Pagination, filtering, sorting

- **Cursor pagination by default** (`?limit=20&cursor=...`): stable under concurrent writes, cheap on the DB. Return `nextCursor: null` when exhausted. Make cursors opaque (base64 of sort key + id), never raw offsets.
- Offset pagination (`?limit&offset`) only for small, admin-ish datasets; if used, cap and document `total` cost.
- Always cap `limit` server-side (`z.coerce.number().int().min(1).max(100).default(20)`).
- Filtering via explicit query params (`?status=open&assignee=me`) validated against an allowlist — never pass raw query params into DB queries.
- Sorting: `?sort=-createdAt,title` (leading `-` = descending), validated with `z.enum`.

## Caching & conditional requests

- Default API responses to `Cache-Control: no-store` (auth-dependent data) or `private, max-age=0, must-revalidate`; opt public, immutable data into real caching deliberately.
- `etag()` middleware from `hono/etag` adds ETags and handles `If-None-Match` → 304 automatically — cheap win for GET-heavy APIs.
- For lost-update protection on writes, support optimistic concurrency: return an `ETag`/version on reads, require `If-Match` on PUT/PATCH, reply 412 on mismatch.
- HEAD is free in Hono (auto-derived from GET) — headers like `X-Total-Count` set in GET handlers appear on HEAD too.

## Idempotency for unsafe operations

POSTs with side effects that must not double-execute (payments, sends) should accept an `Idempotency-Key` header: validate it (`validator('header', ...)` with a **lowercase** key), store the first response keyed by it, replay that response on retries within a window, and reply 409 if the same key arrives with a different payload.

## Misc contract hygiene

- Every response should carry the request id header (`X-Request-Id`) — the `requestId` middleware sets `c.get('requestId')`; echo it in error bodies too.
- Accept and produce `application/json; charset=utf-8`; reject unexpected content types on write endpoints with 415 rather than silently parsing `{}`.
- Document deprecations with `Deprecation`/`Sunset` headers before removing anything.
- Long-running work: return `202 Accepted` + a status resource (`GET /jobs/:id`) instead of holding the connection; or stream progress via SSE (`streamSSE`).
