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

The server publishes its own API documentation: an OpenAPI document at `/api/openapi`, a browsable Scalar UI at `/api/docs`, and an LLM-oriented Markdown rendering at `/llms.txt`. Route descriptions live beside the handlers in `src/api/*.ts`.

## S2 chat store

Chat message history is stored in S2. The server issues short-lived stream-scoped
tokens for direct reads. Every client writes through the backend, which applies
policy, sanitizes, signs, and appends to S2. Direct client append is not supported.

Required S2 and chat-signing environment variables:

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

## Agent directory search

Directory search is served by `GET /api/profiles` straight from PostgreSQL (substring
matching over agent name, username, and description). No external search index is
required. `src/infra/turbopuffer.ts` holds an unwired client helper for a future
hybrid index.

Other optional environment variables:

```sh
CHAT_SHARE_HASH_SECRET=... # HMAC key for PII share-permission valueHashes; falls back to the signing JWK
```
