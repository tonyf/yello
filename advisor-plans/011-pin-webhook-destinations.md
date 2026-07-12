# Plan 011: Pin webhook deliveries to validated public addresses

> **Executor instructions**: Follow every step and verification gate. Do not substitute a hostname pre-check followed by
> ordinary `fetch(url)`; that remains vulnerable to DNS rebinding. Stop on any STOP condition and update plan 011 in
> `advisor-plans/README.md` when complete unless a reviewer owns the index.
>
> **Drift check (run first)**:
> `git diff --stat 192296f..HEAD -- packages/server/src/schemas/webhook-endpoints.ts packages/server/src/lib/webhook-delivery.ts packages/server/src/lib/webhook-destination.ts packages/server/tests/api/webhook-endpoints.test.ts packages/server/tests/lib/webhook-delivery.test.ts packages/server/tests/lib/webhook-delivery.integration.test.ts docs/webhook-endpoints-api.md`

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `192296f`, 2026-07-12
- **Linear**: [YELLO-83](https://linear.app/dream3d/issue/YELLO-83)

## Why this matters

Endpoint creation rejects obvious private hostname strings, but delivery performs a fresh unconstrained DNS lookup. A
hostname can pass validation and later resolve to loopback, private, link-local, or metadata infrastructure. Delivery must
validate every resolved address and bind the actual connection to one of those exact validated addresses while preserving
the original hostname for TLS and HTTP Host semantics.

## Current state

- `packages/server/src/schemas/webhook-endpoints.ts:19-41` inspects URL hostname text and recognizes only selected literal
  private ranges.
- `packages/server/src/lib/webhook-delivery.ts:253-266` calls `fetch(endpoint.url)` with redirects disabled but no resolved
  address policy.
- `packages/server/tests/lib/webhook-delivery.integration.test.ts` injects `fetchFn`; preserve injection for normal delivery
  tests while adding a lower-level destination/transport seam.
- Existing behavior signs the exact stored body and sends the original endpoint URL with redirects disabled. Preserve it.

Target transport contract:

```text
parse HTTPS URL -> resolve A/AAAA -> reject if any candidate is non-public
-> choose validated candidate -> connect to that exact IP
-> TLS SNI + certificate validation use original hostname
-> HTTP Host uses original hostname -> no redirects
```

Allow plain HTTP only under an explicit development/test configuration already documented or introduced narrowly; hosted
production delivery should require HTTPS.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Schema/API tests | `cd packages/server && bunx vitest run tests/api/webhook-endpoints.test.ts` | exit 0 |
| Delivery tests | `cd packages/server && bunx vitest run tests/lib/webhook-delivery.test.ts tests/lib/webhook-delivery.integration.test.ts` | exit 0 |
| Server typecheck | `bun run --cwd packages/server typecheck` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/schemas/webhook-endpoints.ts packages/server/src/lib/webhook-delivery.ts packages/server/src/lib/webhook-destination.ts packages/server/tests/api/webhook-endpoints.test.ts packages/server/tests/lib/webhook-delivery.test.ts packages/server/tests/lib/webhook-delivery.integration.test.ts` | exit 0 |
| Full gate | `bun run validate` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/schemas/webhook-endpoints.ts`
- `packages/server/src/lib/webhook-destination.ts` (create)
- `packages/server/src/lib/webhook-delivery.ts`
- `packages/server/tests/api/webhook-endpoints.test.ts`
- `packages/server/tests/lib/webhook-delivery.test.ts`
- `packages/server/tests/lib/webhook-delivery.integration.test.ts`
- `docs/webhook-endpoints-api.md`

**Out of scope**:
- Redirect following.
- Webhook retry/claim concurrency (plan 012).
- Changing signature headers, payload format, endpoint ownership, or secrets.
- General-purpose outbound proxy infrastructure.

## Git workflow

- Branch: `codex/yello-webhook-destination-pinning`
- One commit: `fix(webhooks): pin validated delivery destinations`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Build a complete public-address classifier

Create `webhook-destination.ts` around standard URL parsing, `node:dns/promises.lookup({ all: true, verbatim: true })`, and
`node:net.isIP`. Reject IPv4/IPv6 loopback, private/ULA, link-local, unspecified, multicast, documentation/reserved ranges,
carrier-grade NAT, IPv4-mapped IPv6 equivalents, and metadata hostnames. Normalize alternate textual encodings through the
IP parser rather than prefix matching. Reject the destination when any returned address is non-public; do not select only
the convenient public answer from a mixed response.

**Verify**: table-driven unit tests pass for public examples and defensively named private/reserved cases without including
actionable cloud-metadata request payloads.

### Step 2: Add a pinned HTTPS transport

Implement the delivery request using `node:https.request` (and narrowly gated `node:http.request` for explicit local dev if
required). Supply a `lookup` callback that returns the already validated selected IP, while the request URL retains the
original hostname so SNI, certificate verification, and Host header remain correct. Preserve abort timeout, POST body,
headers, response status, and redirect refusal. Expose injected resolver/request seams for deterministic tests.

**Verify**: a test resolver that changes answers after validation cannot change the connected address; mixed/private
answers are rejected before the request seam is invoked.

### Step 3: Use the transport in webhook delivery

Replace the production `fetch(endpoint.url)` path with the pinned transport. Keep `fetchFn` only as a clearly test-only
compatibility seam if necessary, or replace tests with the new injected transport. Convert policy failures into the normal
retry/dead-letter error path without exposing internal addresses in API responses.

**Verify**: existing HMAC, retry, dead-letter, and manual-requeue tests still pass.

### Step 4: Tighten creation/update validation and docs

Share syntactic scheme/hostname validation where practical, but treat delivery-time resolution as authoritative. Document
HTTPS production requirements, redirects disabled, and public-address enforcement without documenting bypass techniques.

**Verify**: endpoint API tests and touched lint pass.

### Step 5: Run final gates

Run server typecheck and `bun run validate`; inspect scope.

**Verify**: all commands exit 0 and only in-scope files plus the index changed.

## Test plan

- Literal and resolved private IPv4/IPv6 destinations are rejected.
- IPv4-mapped IPv6 and mixed public/private answers are rejected.
- A resolver answer change cannot redirect the already pinned connection.
- Original hostname is used for TLS servername and Host while connection uses validated IP.
- Redirect responses remain responses, never followed.
- Existing signature, timeout, retry, and dead-letter behavior passes.

## Done criteria

- [ ] Production webhook delivery connects only to a validated public IP.
- [ ] Validation and connection use the same pinned address.
- [ ] TLS validates against the original endpoint hostname.
- [ ] Tests, typecheck, touched lint, and full validation pass.
- [ ] Plan 011 is marked DONE.

## STOP conditions

- The proposed transport cannot pin the actual socket address while preserving TLS hostname verification.
- The only available implementation is “resolve/check, then ordinary fetch by hostname.”
- Product requirements demand private-network webhooks without a separately designed allowlist/network boundary.
- A verification fails twice.

## Maintenance notes

Reviewers must inspect the socket connection seam, not just the classifier. Proxy support, if added later, requires a new
threat model because the proxy—not this process—may perform DNS resolution.
