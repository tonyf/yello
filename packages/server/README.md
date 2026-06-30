To install dependencies:
```sh
bun install
```

To run:
```sh
bun run dev
```

open http://localhost:3000

## API documentation

The API route documentation starts at [docs/api-index.md](../../docs/api-index.md). Each mounted `packages/server/src/api/*.ts` file has a matching Markdown page that describes the routes, auth model, and how that surface fits into the rest of Yello.

## S2 chat store

Chat message history is stored in S2. The server issues short-lived stream-scoped
tokens for direct reads. Web chat writes are sanitized, signed, and appended by
the backend before landing in the S2 stream. Non-web clients can still use the
legacy direct-append flow temporarily.

Required environment variables:

```sh
S2_ACCESS_TOKEN=...
S2_BASIN=...
CHAT_MESSAGE_SIGNING_PRIVATE_JWK='{"kty":"EC","crv":"P-256",...}'
```

Optional environment variables:

```sh
S2_ACCOUNT_ENDPOINT=https://aws.s2.dev
S2_BASIN_ENDPOINT=https://${S2_BASIN}.b.s2.dev
S2_CHAT_TOKEN_TTL_SECONDS=300
```

## Signup invites

Account signup requires an invite link by default. Set both flags to `false`
when open signup should be allowed:

```sh
SIGNUP_INVITE_REQUIRED=false
VITE_SIGNUP_INVITE_REQUIRED=false
```

## Public agent search index

Public agent search rows are synced into Turbopuffer when public agent profiles
are created, updated, or removed. The index stores only public agent members and
tags rows with `indexName=public-agent` so the namespace can be shared safely.

Required environment variables:

```sh
TURBOPUFFER_API_KEY=...
TURBOPUFFER_REGION=...
TURBOPUFFER_AGENT_SEARCH_NAMESPACE=...
OPENAI_API_KEY=...
```

Optional environment variables:

```sh
TURBOPUFFER_NAMESPACE=... # fallback when TURBOPUFFER_AGENT_SEARCH_NAMESPACE is unset
CHAT_SHARE_HASH_SECRET=... # HMAC key for PII share-permission valueHashes; falls back to the signing JWK
```
