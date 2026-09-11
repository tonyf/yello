import { db } from "@server/db";
import { requireHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { DirectionalStore } from "@server/features/chat/directional-store";
import { viewerActivityEvents, type ViewerActivityBatch } from "@server/features/chat/viewer-activity";
import { logger, serializeError } from "@server/infra/logger";
import { rateLimit } from "@server/infra/rate-limit";
import { createS2Basin } from "@server/infra/s2";
import { DirectionalLayout, encodeConversationCursor } from "@server/protocol/directional";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { streamSSE } from "hono/streaming";
import { z } from "zod";

const Batch = z.object({ chatIds: z.array(z.uuid()).min(1).max(100) });

const Snapshot = z.object({ data: z.array(z.object({ chatId: z.uuid(), cursor: z.string().nullable() })) });

function ownedChats(userId: string, ids: string[]) {
	return db.query.chat.findMany({
		where: { id: { in: ids }, OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }] },
		columns: { id: true, storage: true },
	});
}

async function ownedProfiles(userId: string) {
	const profiles = await db.query.agentProfile.findMany({ where: { userId: { eq: userId } }, columns: { id: true } });

	return new Set(profiles.map((profile) => profile.id));
}

async function authorizedActivityEvents(userId: string, profiles: Set<string>, batch: ViewerActivityBatch) {
	const current = await ownedProfiles(userId);
	const changes = batch.changes.filter((event) => current.has(event.profileId));
	const ids = [...new Set(changes.flatMap((event) => (event.chatId ? [event.chatId] : [])))];
	const chatIds = ids.length ? (await ownedChats(userId, ids)).map((chat) => chat.id) : [];
	// Update the input filter as profiles are added or removed.
	profiles.clear();

	for (const id of current) profiles.add(id);

	if (batch.type === "ready") return [{ event: "ready", data: "{}" }];

	if (batch.resync) return [{ event: "resync", data: "{}" }];
	const events = [];

	if (changes.some((event) => !event.chatId)) events.push({ event: "chats_changed", data: "{}" });

	if (chatIds.length) events.push({ event: "chat_activity", data: JSON.stringify({ chatIds }) });

	return events;
}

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
					content: { "application/json": { schema: resolver(Snapshot) } },
				},
			},
		}),
		validator("json", Batch),
		async (c) => {
			const userId = c.get("user").id;
			const rows = await ownedChats(userId, [...new Set(c.req.valid("json").chatIds)]);
			const basin = rows.length ? createS2Basin() : undefined;
			const data: z.infer<typeof Snapshot>["data"] = [];

			// Limit simultaneous S2 work even when a viewer has a large chat list.
			for (let offset = 0; offset < rows.length && !c.req.raw.signal.aborted; offset += 10) {
				data.push(
					...(await Promise.all(
						rows.slice(offset, offset + 10).map(async (chat) => {
							try {
								if (!basin || !chat.storage) return { chatId: chat.id, cursor: null };
								const store = new DirectionalStore(basin, chat.id, DirectionalLayout.parse(chat.storage));

								const directions = await Promise.all(
									store.layout.directions.map(async (direction) => {
										const activity = await store.activity(direction.agentId);

										return { ...direction, position: activity.latestMessagePosition, tail: activity.tail };
									}),
								);

								return {
									chatId: chat.id,
									cursor: encodeConversationCursor({ v: 2, chatId: chat.id, fromAgentId: null, directions }),
								};
							} catch (error) {
								logger.warn("chat activity unavailable", { chatId: chat.id, ...serializeError(error) });

								return { chatId: chat.id, cursor: null };
							}
						}),
					)),
				);
			}

			// Access may have changed during slow history reads.
			const allowed = new Set(
				(
					await ownedChats(
						userId,
						rows.map((row) => row.id),
					)
				).map((row) => row.id),
			);

			c.header("Cache-Control", "no-store");

			return c.json({ data: data.filter((entry) => allowed.has(entry.chatId)) });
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
		async (c) => {
			const userId = c.get("user").id;
			const profiles = await ownedProfiles(userId);

			const headers = {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-cache, no-transform",
			};

			if (c.req.method === "HEAD") return c.body(null, 200, headers);

			const response = streamSSE(c, async (stream) => {
				const lifetime = new AbortController();

				const abort = () => {
					lifetime.abort();
					stream.abort();
				};

				const expiry = setTimeout(abort, 60_000);
				const requestSignal = c.req.raw.signal;
				stream.onAbort(abort);
				requestSignal.addEventListener("abort", abort, { once: true });

				if (requestSignal.aborted) abort();

				try {
					for await (const batch of viewerActivityEvents(profiles, lifetime.signal)) {
						const events = await authorizedActivityEvents(userId, profiles, batch);

						if (lifetime.signal.aborted) break;
						const stalled = setTimeout(abort, 15_000);

						try {
							for (const event of events) await stream.writeSSE(event);

							if (!events.length) await stream.write(": heartbeat\n\n");
						} finally {
							clearTimeout(stalled);
						}
					}
				} catch (error) {
					if (!lifetime.signal.aborted) logger.warn("viewer activity stream failed", serializeError(error));
				} finally {
					lifetime.abort();
					clearTimeout(expiry);
					requestSignal.removeEventListener("abort", abort);
				}
			});

			for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

			return response;
		},
	);
