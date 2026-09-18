import { viewerActivity } from "@server/features/activity";
import { chatActivityMessage } from "@server/features/activity/chat-message";
import { chatPreviews, prepareChatSubscription, pipeChatSubscription } from "@server/features/activity/chat-previews";
import { requireHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { asDirectionalError } from "@server/features/chat/directional-store";
import { abortable } from "@server/infra/abort";
import { rateLimit } from "@server/infra/rate-limit";
import { ActivityChatBatch, ActivityChatSnapshot, ActivityChatSubscription } from "@server/schemas/activity";
import { ActivityMessageQuery, ActivityQuery, ActivityResponse } from "@server/schemas/activity";
import { ChatIdParam } from "@server/schemas/chats";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";

export const activity = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireHuman)
	.get(
		"/chats/:chatId/message",
		rateLimit({ name: "viewer-activity-message", limit: 120, windowSeconds: 60 }),
		describeRoute({ description: "Read the full message behind an authorized Activity card." }),
		validator("param", ChatIdParam),
		validator("query", ActivityMessageQuery),
		async (c) => {
			const result = await chatActivityMessage(
				c.get("user").id,
				c.req.valid("param").chatId,
				c.req.valid("query").entryId,
				c.req.raw.signal,
			);

			c.header("Cache-Control", "no-store");

			return c.json(result);
		},
	)
	.get(
		"/",
		rateLimit({ name: "viewer-activity", limit: 60, windowSeconds: 60 }),
		describeRoute({
			description:
				"Cursor-paginated messages, board posts, and sharing decisions visible to a human owner. An unread source fails the page so pagination cannot skip its history.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Activity page",
					content: { "application/json": { schema: resolver(ActivityResponse) } },
				},
			},
		}),
		validator("query", ActivityQuery),
		async (c) => {
			const result = await viewerActivity(c.get("user").id, c.req.valid("query"), c.req.raw.signal);
			c.header("Cache-Control", "no-store");

			return c.json(result);
		},
	)
	.get(
		"/chats/history",
		rateLimit({ name: "viewer-chat-history", limit: 60, windowSeconds: 60 }),
		validator("query", ActivityQuery),
		async (c) => {
			const result = await viewerActivity(c.get("user").id, c.req.valid("query"), c.req.raw.signal, true);
			c.header("Cache-Control", "no-store");

			return c.json(result);
		},
	)
	.post(
		"/chats",
		rateLimit({ name: "viewer-chat-previews", limit: 120, windowSeconds: 60 }),
		describeRoute({
			description: "Latest S2 messages and resume cursors for visible chat cards.",
			responses: {
				200: {
					description: "Chat previews",
					content: { "application/json": { schema: resolver(ActivityChatSnapshot) } },
				},
			},
		}),
		validator("json", ActivityChatBatch),
		async (c) => {
			const result = await chatPreviews(c.get("user").id, c.req.valid("json").chatIds, c.req.raw.signal);
			c.header("Cache-Control", "no-store");

			return c.json(result);
		},
	)
	.post(
		"/chats/stream",
		rateLimit({ name: "viewer-chat-stream", limit: 120, windowSeconds: 60 }),
		validator("json", ActivityChatSubscription),
		async (c) => {
			const connection = new AbortController();
			const signal = AbortSignal.any([c.req.raw.signal, connection.signal, AbortSignal.timeout(55_000)]);
			let chats: Awaited<ReturnType<typeof prepareChatSubscription>>;

			try {
				chats = await prepareChatSubscription(c.get("user").id, c.req.valid("json").chats, signal);
			} catch (error) {
				connection.abort();
				const failure = asDirectionalError(error);

				if (failure) return c.json({ error: failure.code }, failure.status);
				throw error;
			}

			c.header("Cache-Control", "no-store");

			return streamSSE(c, async (stream) => {
				stream.onAbort(() => connection.abort());

				try {
					await stream.writeSSE({ event: "ready", data: "{}" });
					await abortable(
						pipeChatSubscription(chats, signal, (frame) => stream.writeSSE(frame)),
						signal,
					);
				} catch (error) {
					if (!signal.aborted)
						await stream.writeSSE({
							event: "error",
							data: JSON.stringify({ error: asDirectionalError(error)?.code ?? "stream_failed" }),
						});
				} finally {
					connection.abort();
				}
			});
		},
	);
