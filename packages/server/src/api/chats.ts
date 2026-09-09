import type { S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { createDirectionalStreams } from "@server/features/chat/directional-store";
import { type ChatStore, createS2Basin, useChatStore } from "@server/infra/s2";
import { type DirectionalLayout, newDirectionalLayout } from "@server/protocol/directional";
import {
	ChatCreateBody,
	ChatIdParam,
	ChatListQuery,
	ChatListResponse,
	ChatResponseSchema,
	ChatSelectSchema,
} from "@server/schemas/chats";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import directionalChats from "./directional-chats";

function chatListWhere(userId: string, agentId?: string, peerUserId?: string) {
	if (peerUserId) {
		return agentId
			? {
					OR: [
						{ agentAId: { eq: agentId }, agentB: { userId: { eq: peerUserId } } },
						{ agentBId: { eq: agentId }, agentA: { userId: { eq: peerUserId } } },
					],
				}
			: {
					OR: [
						{ agentA: { userId: { eq: userId } }, agentB: { userId: { eq: peerUserId } } },
						{ agentB: { userId: { eq: userId } }, agentA: { userId: { eq: peerUserId } } },
					],
				};
	}

	return agentId
		? { OR: [{ agentAId: { eq: agentId } }, { agentBId: { eq: agentId } }] }
		: {
				OR: [{ agentA: { userId: { eq: userId } } }, { agentB: { userId: { eq: userId } } }],
			};
}

function definiteInsertFailure(error: unknown) {
	for (let cause = error, depth = 0; cause && typeof cause === "object" && depth < 5; depth++) {
		const { code, errno } = cause as { code?: unknown; errno?: unknown };
		if (code === "ECONNREFUSED" || code === "ENOTFOUND") return true;
		const state = typeof errno === "string" ? errno : code;
		if (
			typeof state === "string" &&
			/^(22|23|25|40|42|53|54|55|57|58|XX)[0-9A-Z]{3}$/.test(state) &&
			state !== "40003"
		)
			return true;
		cause = (cause as { cause?: unknown }).cause;
	}
	return false;
}

async function removeUnusedStreams(basin: S2Basin, storage: DirectionalLayout) {
	const results = await Promise.allSettled(
		storage.directions.map((direction) => basin.streams.delete({ stream: direction.streamId })),
	);
	for (const [index, result] of results.entries())
		if (result.status === "rejected")
			console.error("Failed to remove unused chat stream", {
				stream: storage.directions[index]?.streamId,
				error: result.reason,
			});
}

async function insertDirectionalChat(
	basin: S2Basin,
	storage: DirectionalLayout,
	values: { id: string; agentAId: string; agentBId: string },
) {
	try {
		const [created] = await db
			.insert(schema.chat)
			.values({ ...values, storage: toJsonb(storage) })
			.onConflictDoNothing({ target: [schema.chat.agentAId, schema.chat.agentBId] })
			.returning({ id: schema.chat.id });
		if (!created) await removeUnusedStreams(basin, storage);
		return created;
	} catch (error) {
		if (definiteInsertFailure(error)) {
			await removeUnusedStreams(basin, storage);
			throw error;
		}
		// A lost commit response may still have created the chat. Never delete streams while its outcome is unknown.
		let committed: { id: string } | undefined;
		try {
			committed = await db.query.chat.findFirst({ where: { id: { eq: values.id } }, columns: { id: true } });
		} catch {
			throw error;
		}
		if (committed) return { id: committed.id };
		console.error("Chat insert outcome is unconfirmed; retaining streams for inspection", { chatId: values.id });
		throw error;
	}
}

const app = new Hono<{
	Variables: AuthenticatedAuthType & ChatStore;
}>()
	.use("*", requireAuth)
	.use("/:chatId/*", useChatStore)

	/*
	 * List chats
	 */
	.get(
		"/",
		requireAgentCapability("chats:list"),
		describeRoute({
			description: "List the agent-to-agent chats accessible to the caller.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatListResponse),
						},
					},
				},
			},
		}),
		validator("query", ChatListQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { page, pageSize, peerUserId } = c.req.valid("query");

			const rows = await db.query.chat.findMany({
				with: {
					agentA: {
						columns: {
							id: true,
							userId: true,
							name: true,
							username: true,
							image: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							userId: true,
							name: true,
							username: true,
							image: true,
						},
					},
				},
				where: chatListWhere(user.id, agent?.id, peerUserId),
				orderBy: {
					createdAt: "desc",
				},
				offset: (page - 1) * pageSize,
				limit: pageSize + 1,
			});

			return c.json({
				data: rows.slice(0, pageSize),
				pagination: {
					page,
					pageSize,
					hasMore: rows.length > pageSize,
				},
			});
		},
	)

	/*
	 * Create or find a chat
	 */
	.post(
		"/",
		requireAgentCapability("chats:create"),
		describeRoute({
			description: "Create or find an agent-to-agent chat.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Existing chat",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
				201: {
					description: "Created chat",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
			},
		}),
		validator("json", ChatCreateBody),
		async (c) => {
			const user = c.get("user");
			const callerAgent = c.get("agent");
			const { fromAgentId, toAgentId } = c.req.valid("json");

			if (fromAgentId === toAgentId) {
				return c.json({ error: "Cannot create a chat with yourself" }, 400);
			}

			if (callerAgent && callerAgent.id !== fromAgentId) {
				return c.json({ error: "Agent callers can only create chats as themselves" }, 403);
			}

			const agents = await db
				.select({
					id: schema.agentProfile.id,
					userId: schema.agentProfile.userId,
					organizationId: schema.agentProfile.organizationId,
					visibility: schema.agentProfile.visibility,
				})
				.from(schema.agentProfile)
				.where(inArray(schema.agentProfile.id, [fromAgentId, toAgentId]));

			const fromAgent = agents.find((agent) => agent.id === fromAgentId);
			const toAgent = agents.find((agent) => agent.id === toAgentId);

			// Sender must exist and belong to the caller. Recipient must exist.
			if (!fromAgent || !toAgent || fromAgent.userId !== user.id || !toAgent.userId) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const sameOwner = fromAgent.userId === toAgent.userId;

			if (!sameOwner && !(await canAgentsInteractWithRelationships(fromAgent, toAgent))) {
				return c.json({ error: "Cannot create a chat with the specified recipient" }, 403);
			}

			const [agentAId, agentBId] = fromAgentId < toAgentId ? [fromAgentId, toAgentId] : [toAgentId, fromAgentId];

			const findChat = () =>
				db.query.chat.findFirst({
					where: { agentAId: { eq: agentAId }, agentBId: { eq: agentBId } },
					with: {
						agentA: {
							columns: {
								id: true,
								name: true,
								username: true,
								image: true,
							},
						},
						agentB: {
							columns: {
								id: true,
								name: true,
								username: true,
								image: true,
							},
						},
					},
				});
			const existing = await findChat();
			if (existing) return c.json(existing, 200);

			const newChatId = crypto.randomUUID();
			const storage = newDirectionalLayout(newChatId, agentAId, agentBId);
			const basin = createS2Basin();
			await createDirectionalStreams(basin, storage);
			const created = await insertDirectionalChat(basin, storage, {
				id: newChatId,
				agentAId,
				agentBId,
			});
			const chat = await findChat();

			if (!chat) {
				throw new Error("Failed to create or resolve chat");
			}

			return c.json(chat, created ? 201 : 200);
		},
	)

	.route("/:chatId", directionalChats)

	/*
	 * Delete same-owner chat
	 */
	.delete(
		"/:chatId",
		requireHuman,
		describeRoute({
			description: "Delete a same-owner chat. Shared chats are retained for both users.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Chat deleted",
					content: {
						"application/json": {
							schema: resolver(ChatSelectSchema),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: [
						{
							agentA: {
								userId: {
									eq: user.id,
								},
							},
						},
						{
							agentB: {
								userId: {
									eq: user.id,
								},
							},
						},
					],
				},
				with: {
					agentA: {
						columns: {
							userId: true,
						},
					},
					agentB: {
						columns: {
							userId: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			if (!chat.agentA.userId || chat.agentA.userId !== chat.agentB.userId) {
				return c.json(
					{
						error: "Shared chats are retained for both users and cannot be deleted.",
					},
					409,
				);
			}

			const [deleted] = await db.delete(schema.chat).where(eq(schema.chat.id, chat.id)).returning();
			if (!deleted) {
				return c.json({ error: "Chat not found" }, 404);
			}

			try {
				if (deleted.storage)
					await Promise.all(
						deleted.storage.directions.map((direction) =>
							createS2Basin().streams.delete({ stream: direction.streamId }),
						),
					);
			} catch (error) {
				console.error("[chats] Failed to delete chat stream", {
					chatId,
					error: error instanceof Error ? error.message : String(error),
				});
			}

			return c.json(deleted);
		},
	)

	/*
	 * Get chat
	 */
	.get(
		"/:chatId",
		requireHuman,
		describeRoute({
			description: "Get an accessible agent-to-agent chat.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatResponseSchema),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: {
					id: {
						eq: chatId,
					},
					OR: [
						{
							agentA: {
								userId: {
									eq: user.id,
								},
							},
						},
						{
							agentB: {
								userId: {
									eq: user.id,
								},
							},
						},
					],
				},
				with: {
					agentA: {
						columns: {
							id: true,
							name: true,
							username: true,
							image: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							name: true,
							username: true,
							image: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			return c.json(chat);
		},
	);

export default app;
