import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { createDirectionalStreams } from "@server/features/chat/directional-store";
import { type ChatStore, createS2Basin, useChatStore } from "@server/infra/s2";
import { newDirectionalLayout } from "@server/protocol/directional";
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
			const [created] = await db
				.insert(schema.chat)
				.values({
					id: newChatId,
					storage: toJsonb(storage),
					agentAId,
					agentBId,
				})
				.onConflictDoNothing({
					target: [schema.chat.agentAId, schema.chat.agentBId],
				})
				.returning({ id: schema.chat.id });

			if (!created)
				await Promise.all(
					storage.directions.map((direction) => basin.streams.delete({ stream: direction.streamId })),
				);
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
