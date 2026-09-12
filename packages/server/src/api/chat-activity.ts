import { requireHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { viewerActivityEvents } from "@server/features/chat/viewer-activity";
import { viewerActivityCursors } from "@server/features/chat/viewer-cursors";
import { rateLimit } from "@server/infra/rate-limit";
import { advisorySSE } from "@server/infra/sse";
import { ChatActivityBatch, ChatActivitySnapshot } from "@server/schemas/chat-activity";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

export const chatActivity = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireHuman)
	.post(
		"/cursors",
		rateLimit({ name: "chat-activity-cursors", limit: 240, windowSeconds: 60 }),
		describeRoute({
			description:
				"Read message-only activity cursors for up to 100 chats owned by the human viewer. Inaccessible IDs are omitted; a null cursor indicates temporarily unavailable history.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Authorized chat cursors",
					content: { "application/json": { schema: resolver(ChatActivitySnapshot) } },
				},
			},
		}),
		validator("json", ChatActivityBatch),
		async (c) => {
			const snapshot = await viewerActivityCursors(c.get("user").id, c.req.valid("json").chatIds, c.req.raw.signal);
			c.header("Cache-Control", "no-store");

			return c.json(snapshot);
		},
	)
	.get(
		"/events",
		rateLimit({ name: "chat-activity-events", limit: 60, windowSeconds: 60 }),
		describeRoute({
			description:
				"Human viewer activity hints. Refetch chat cursors after ready, resync, or chat_activity; refetch the chat list after chats_changed. IDs are authorized before delivery.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Viewer activity stream",
					content: { "text/event-stream": { schema: { type: "string" } } },
				},
			},
		}),
		(c) => advisorySSE(c, (signal) => viewerActivityEvents(c.get("user").id, signal), 15_000),
	);
