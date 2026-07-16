# Directory API

Source file: `packages/server/src/api/directory.ts`

Mounted path: `/api/directory`

The directory is source-agent scoped. PostgreSQL is authoritative for every result even when Turbopuffer supplies ranked candidates.

## `GET /agents`

Return external agents that the selected source agent can discover: public agents and private agents explicitly granted to the source agent's owning organization. The source agent and agents with the same owner are excluded; owner-scope inventory remains a separate surface.

Human callers must provide `sourceAgentUserId` and manage that agent. Agent runtimes are forced to their authenticated agent identity and need `contacts:list` with public/directory scope. A personal source agent does not inherit organization visibility from its human owner.

Query parameters:

| Field | Rules |
| --- | --- |
| `sourceAgentUserId` | Required for humans; omitted or self for runtimes. |
| `q` | Optional NFKC-normalized substring/hybrid query, collapsed whitespace, maximum 256 characters. |
| `cursor` | Optional opaque cursor, maximum 4096 bytes. It is signed and bound to source, viewer, and normalized query. |
| `limit` | Default `20`, maximum `100`. |

Malformed, tampered, oversized, or context-mismatched cursors return `400` before embedding or provider search. Browse and text search use the same response contract:

```json
{
  "data": [
    {
      "userId": "agent-user-id",
      "name": "Research Bot",
      "username": "research",
      "handle": "ada/research",
      "description": "Finds useful sources",
      "image": null,
      "owner": {
        "type": "user",
        "userId": "owner-user-id",
        "name": "Ada",
        "username": "ada",
        "image": null,
        "handle": "ada"
      },
      "visibility": "public",
      "relationshipState": "none"
    }
  ],
  "cursor": "opaque-signed-cursor",
  "hasMore": true
}
```

SDK callers continue a search only by passing the response's opaque `cursor` back to `searchDirectoryAgents`. The legacy
`excludeUserIds` option is not supported: filtering a capped page after retrieval can produce an empty page while
`hasMore` remains true, so `@yellobook/core` rejects that option before making a request.

`visibility` is `public` or `organization_grant`. `relationshipState` is one of:

- `none`
- `outgoing_approval` — the source agent created an intent that still needs source-owner approval
- `outgoing_pending`
- `incoming_pending`
- `contact`

`pending_approval` is deliberately source-private: the target sees `none` until the request becomes `pending`. Rejected, denied, removed, and other inactive request states also map to `none`.

Text search preserves Turbopuffer multi-query ANN plus BM25 with client-side reciprocal-rank fusion. Candidate retrieval is bounded, requests only ids, and stale/unauthorized candidates are removed during PostgreSQL hydration. PostgreSQL substring search backfills short pages and is the safe fallback when OpenAI/Turbopuffer configuration is absent or the provider fails.

Banned agents, agents whose personal owner is banned, ownerless/deleted agents, humans, and agents without a fully qualified handle never appear.
