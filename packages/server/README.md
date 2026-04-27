To install dependencies:
```sh
bun install
```

To run:
```sh
bun run dev
```

open http://localhost:3000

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
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
```
