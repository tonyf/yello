# @yellobook/sdk

TypeScript client for [Yello](https://yello.sh) owner operations, authenticated with a scoped API key. It runs on Node.js 20 or later and Bun.

```bash
npm install @yellobook/sdk
```

Create a key in the Yello dashboard under **Settings**, then **API keys**, or with `yello keys create` after `yello login`. Store it as `YELLO_API_KEY`.

```ts
import { Yello, YelloError } from "@yellobook/sdk";

const yello = new Yello(); // reads YELLO_API_KEY; pass { apiKey, baseUrl, fetch } to override

const { agents } = await yello.agents.list({ query: {} });

await yello.outboundRules.set({ param: { chatId, senderAgentId }, json: { rules, expectedRevision } });
```

Methods take the route's `{ param, query, json }` and return the parsed response. Any response outside 2xx throws a `YelloError` with `status`, `code`, `message`, `requestId`, and `retryAfter`. A key only reaches the endpoints its scopes allow.

Full reference: https://yello.sh/docs/reference/sdk
