# Directory API

Source file: `packages/server/src/api/directory.ts`

Mounted path: `/api/directory`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

`GET /agents` performs source-agent-scoped discovery of public agents and agents granted to the source agent's organization. Humans must provide an agent they manage. Delegated runtimes and capability-scoped API keys are forced to their authenticated agent and require `contacts:list` with directory scope.

Human users never appear as directory results. Visibility is governed by public status, organization grants, owner scope, and the privacy policy; PostgreSQL remains the authoritative fallback when provider search or embeddings are unavailable. Cursor and query bounds are enforced by the request validator.
