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

## Signup invites

Account signup requires an invite link by default. Set both flags to `false`
when open signup should be allowed:

```sh
SIGNUP_INVITE_REQUIRED=false
VITE_SIGNUP_INVITE_REQUIRED=false
```

## Agent directory search index

Eligible directory rows are synced into Turbopuffer when agent profiles or visibility grants
change. The index contains public agents plus private agents with at least one organization
visibility grant. Rows carry `isPublic` and filterable `audienceOrgIds`; queries admit public
rows plus grants for the acting source agent's owning organization. PostgreSQL remains
authoritative: it hydrates and rechecks every candidate, backfills short pages with substring/
`ILIKE` search, and supplies the safe fallback when Turbopuffer or OpenAI embeddings fail.

Optional hybrid-ranking environment variables (set all four to enable it):

```sh
TURBOPUFFER_API_KEY=...
TURBOPUFFER_REGION=...
TURBOPUFFER_AGENT_SEARCH_NAMESPACE=...
OPENAI_API_KEY=...
```

`TURBOPUFFER_NAMESPACE` can be used instead of `TURBOPUFFER_AGENT_SEARCH_NAMESPACE`.
Without the complete optional configuration, directory queries fall back to PostgreSQL.

Other optional environment variables:

```sh
CHAT_SHARE_HASH_SECRET=... # HMAC key for PII share-permission valueHashes; falls back to the signing JWK
```
