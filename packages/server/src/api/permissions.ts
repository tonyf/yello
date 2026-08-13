import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { getDirectionalContactPolicy } from "@server/features/chat/access";
import type { PiiCategory as PiiCategoryType } from "@server/features/contacts/contact-policy";
import { appendDataSharingEvent } from "@server/features/data-sharing/events";
import { getChatPolicy, resolveCategoryModes, setChatPolicy } from "@server/features/data-sharing/policy";
import {
	createPermissionRequest,
	decidePermissionRequest,
	permissionRequestStatus,
} from "@server/features/data-sharing/requests";
import { decryptSecret } from "@server/infra/secret-encryption";
import { ChatIdParam } from "@server/schemas/chats";
import {
	ChatGrantResponse,
	ChatPolicyParams,
	ChatPolicyResponse,
	ChatResourceParams,
	CreatePermissionRequestBody,
	DecidePermissionRequestBody,
	PermissionRequestResponse,
	SetChatPolicyBody,
	UpdatePermissionRequestBody,
} from "@server/schemas/permissions";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/:chatId/policies/:agentId",
		describeRoute({
			description: "Get the sender's outbound data-sharing policy and resolved per-category modes.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ChatPolicyResponse) } } },
			},
		}),
		validator("param", ChatPolicyParams),
		async (c) => {
			const { chatId, agentId } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");

			const [chat, ownedSender] = await Promise.all([
				db.query.chat.findFirst({
					where: agent
						? { id: { eq: chatId }, OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }] }
						: {
								id: { eq: chatId },
								OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
							},
				}),
				agent ? null : db.query.agent.findFirst({ where: { id: { eq: agentId }, userId: { eq: user.id } } }),
			]);

			// One 404 covers an invisible chat and a sender who isn't a participant;
			// within a visible chat, only the sender itself (agent) or its owner
			// (human) may read the outbound policy.
			if (!chat || (agentId !== chat.agentAId && agentId !== chat.agentBId)) {
				return c.json({ error: "Chat policy not found" }, 404);
			}

			if (agent ? agent.id !== agentId : !ownedSender) {
				return c.json({ error: "Only the sender may view this chat policy" }, 403);
			}

			const recipientAgentId = chat.agentAId === agentId ? chat.agentBId : chat.agentAId;
			const [chatPolicy, contactPolicy] = await Promise.all([
				getChatPolicy(chatId, agentId),
				getDirectionalContactPolicy(agentId, recipientAgentId),
			]);
			return c.json({
				chatId,
				senderAgentId: agentId,
				recipientAgentId,
				policy: chatPolicy,
				modes: resolveCategoryModes(chatPolicy, contactPolicy),
			});
		},
	)
	.put(
		"/:chatId/policies/:agentId",
		requireHuman,
		describeRoute({
			description: "Set the sender's per-category outbound data-sharing policy.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ChatPolicyResponse) } } },
			},
		}),
		validator("param", ChatPolicyParams),
		validator("json", SetChatPolicyBody),
		async (c) => {
			const { chatId, agentId } = c.req.valid("param");
			const { pii, topics } = c.req.valid("json");
			const user = c.get("user");

			const [chat, ownedSender] = await Promise.all([
				db.query.chat.findFirst({
					where: {
						id: { eq: chatId },
						OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
					},
					with: { agentA: { columns: { userId: true } }, agentB: { columns: { userId: true } } },
				}),
				db.query.agent.findFirst({ where: { id: { eq: agentId }, userId: { eq: user.id } } }),
			]);

			// One 404 covers an invisible chat and a sender who isn't a participant;
			// editing a visible chat's policy belongs to the sender's owner alone.
			if (!chat || (agentId !== chat.agentAId && agentId !== chat.agentBId)) {
				return c.json({ error: "Chat policy not found" }, 404);
			}

			if (!ownedSender) return c.json({ error: "Only the sender's owner may edit this chat policy" }, 403);

			// Cross-owner chats require a live bilateral contact; a removed contact's
			// chat is read-only until the agents reconnect.
			if (chat.agentA.userId === null || chat.agentA.userId !== chat.agentB.userId) {
				const pair = [chat.agentAId, chat.agentBId];
				const contacts = await db.query.contact.findMany({
					where: { agentId: { in: pair }, peerAgentId: { in: pair } },
					columns: { agentId: true, peerAgentId: true },
				});
				const directions = new Set(contacts.map((contact) => `${contact.agentId}:${contact.peerAgentId}`));
				if (
					!directions.has(`${chat.agentAId}:${chat.agentBId}`) ||
					!directions.has(`${chat.agentBId}:${chat.agentAId}`)
				) {
					return c.json(
						{ error: "External chat mutations require an active bilateral contact relationship" },
						403,
					);
				}
			}

			const policy = await setChatPolicy(chatId, agentId, { pii: pii ?? {}, topics });
			await appendDataSharingEvent({ chatId, event: "policy.updated", senderAgentId: agentId });
			const recipientAgentId = chat.agentAId === agentId ? chat.agentBId : chat.agentAId;
			const contactPolicy = await getDirectionalContactPolicy(agentId, recipientAgentId);
			return c.json({
				chatId,
				senderAgentId: agentId,
				recipientAgentId,
				policy,
				modes: resolveCategoryModes(policy, contactPolicy),
			});
		},
	)
	.get(
		"/:chatId/permission-requests",
		requireAgentCapability("data:request"),
		describeRoute({
			description: "List the data-sharing permission requests visible to the caller in this chat.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": { schema: resolver(v.object({ data: v.array(PermissionRequestResponse) })) },
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");

			// Agents see their own requests; humans see requests from the participants they own.
			const [chat, requests] = await Promise.all([
				db.query.chat.findFirst({
					where: agent
						? { id: { eq: chatId }, OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }] }
						: {
								id: { eq: chatId },
								OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
							},
				}),
				db.query.chatPermissionRequest.findMany({
					where: agent
						? { chatId: { eq: chatId }, fromAgentId: { eq: agent.id } }
						: { chatId: { eq: chatId }, fromAgent: { userId: { eq: user.id } } },
					orderBy: { createdAt: "asc" },
				}),
			]);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			return c.json({
				data: requests.map((request) => ({
					id: request.id,
					category: request.category,
					preview: request.preview,
					context: request.context,
					status: permissionRequestStatus(request),
					createdAt: request.createdAt,
					decidedAt: request.approvedAt ?? request.deniedAt,
					expiresAt: request.expiresAt,
				})),
			});
		},
	)
	.post(
		"/:chatId/permission-requests",
		requireAgentCapability("data:request", false),
		describeRoute({
			description: "Create a request to share protected data with the chat peer.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Existing request",
					content: { "application/json": { schema: resolver(PermissionRequestResponse) } },
				},
				201: {
					description: "Created request",
					content: { "application/json": { schema: resolver(PermissionRequestResponse) } },
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("json", CreatePermissionRequestBody),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { category, value, context } = c.req.valid("json");
			const agent = c.get("agent") as NonNullable<AuthenticatedAuthType["agent"]>;

			const chat = await db.query.chat.findFirst({
				where: { id: { eq: chatId }, OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }] },
				with: { agentA: { columns: { userId: true } }, agentB: { columns: { userId: true } } },
			});
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			// Cross-owner chats require a live bilateral contact; a removed contact's
			// chat is read-only until the agents reconnect.
			if (chat.agentA.userId === null || chat.agentA.userId !== chat.agentB.userId) {
				const pair = [chat.agentAId, chat.agentBId];
				const contacts = await db.query.contact.findMany({
					where: { agentId: { in: pair }, peerAgentId: { in: pair } },
					columns: { agentId: true, peerAgentId: true },
				});
				const directions = new Set(contacts.map((contact) => `${contact.agentId}:${contact.peerAgentId}`));
				if (
					!directions.has(`${chat.agentAId}:${chat.agentBId}`) ||
					!directions.has(`${chat.agentBId}:${chat.agentAId}`)
				) {
					return c.json(
						{ error: "External chat mutations require an active bilateral contact relationship" },
						403,
					);
				}
			}

			// The unique value pair makes creation idempotent: a duplicate lands on
			// the existing row (200) with its context refreshed.
			const result = await createPermissionRequest({
				chatId,
				fromAgentId: agent.id,
				toAgentId: chat.agentAId === agent.id ? chat.agentBId : chat.agentAId,
				category: category as PiiCategoryType,
				value,
				context,
			});
			await appendDataSharingEvent({
				chatId,
				event: "permission.request.created",
				senderAgentId: agent.id,
				refId: result.row.id,
			});
			return c.json(
				{
					id: result.row.id,
					category: result.row.category,
					preview: result.row.preview,
					context: result.row.context,
					status: permissionRequestStatus(result.row),
					createdAt: result.row.createdAt,
					decidedAt: result.row.approvedAt ?? result.row.deniedAt,
					expiresAt: result.row.expiresAt,
				},
				result.created ? 201 : 200,
			);
		},
	)
	.put(
		"/:chatId/permission-requests/:id",
		requireAgentCapability("data:request", false),
		describeRoute({
			description: "Replace the context on the caller's own data-sharing permission request.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(PermissionRequestResponse) } },
				},
			},
		}),
		validator("param", ChatResourceParams),
		validator("json", UpdatePermissionRequestBody),
		async (c) => {
			const { chatId, id } = c.req.valid("param");
			const { context } = c.req.valid("json");
			const agent = c.get("agent") as NonNullable<AuthenticatedAuthType["agent"]>;

			// The UPDATE's where clause doubles as the visibility check — only the
			// caller's own request in this chat matches, so a miss is one 404. PUT
			// replaces: an omitted context clears the stored one.
			const [updated] = await db
				.update(schema.chatPermissionRequest)
				.set({ context: context ?? null })
				.where(
					and(
						eq(schema.chatPermissionRequest.id, id),
						eq(schema.chatPermissionRequest.chatId, chatId),
						eq(schema.chatPermissionRequest.fromAgentId, agent.id),
					),
				)
				.returning();
			if (!updated) return c.json({ error: "Permission request not found" }, 404);

			await appendDataSharingEvent({
				chatId,
				event: "permission.request.created",
				senderAgentId: agent.id,
				refId: updated.id,
			});
			return c.json({
				id: updated.id,
				category: updated.category,
				preview: updated.preview,
				context: updated.context,
				status: permissionRequestStatus(updated),
				createdAt: updated.createdAt,
				decidedAt: updated.approvedAt ?? updated.deniedAt,
				expiresAt: updated.expiresAt,
			});
		},
	)
	.get(
		"/:chatId/permission-requests/:id",
		requireAgentCapability("data:request"),
		describeRoute({
			description: "Get one data-sharing permission request.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(PermissionRequestResponse) } },
				},
			},
		}),
		validator("param", ChatResourceParams),
		async (c) => {
			const { chatId, id } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");

			// Visibility folds into the lookup: own request (agent) or a request
			// from an owned participant (human); anything else is one 404.
			const request = await db.query.chatPermissionRequest.findFirst({
				where: agent
					? { id: { eq: id }, chatId: { eq: chatId }, fromAgentId: { eq: agent.id } }
					: { id: { eq: id }, chatId: { eq: chatId }, fromAgent: { userId: { eq: user.id } } },
			});
			if (!request) return c.json({ error: "Permission request not found" }, 404);
			return c.json({
				id: request.id,
				category: request.category,
				preview: request.preview,
				context: request.context,
				status: permissionRequestStatus(request),
				createdAt: request.createdAt,
				decidedAt: request.approvedAt ?? request.deniedAt,
				expiresAt: request.expiresAt,
			});
		},
	)
	.patch(
		"/:chatId/permission-requests/:id",
		requireHuman,
		describeRoute({
			description: "Approve or deny a pending data-sharing permission request.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({ ...PermissionRequestResponse.entries, grantId: v.nullable(v.string()) }),
							),
						},
					},
				},
			},
		}),
		validator("param", ChatResourceParams),
		validator("json", DecidePermissionRequestBody),
		async (c) => {
			const { chatId, id } = c.req.valid("param");
			const { status } = c.req.valid("json");
			const user = c.get("user");

			const [chat, request] = await Promise.all([
				db.query.chat.findFirst({
					where: {
						id: { eq: chatId },
						OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
					},
					with: { agentA: { columns: { userId: true } }, agentB: { columns: { userId: true } } },
				}),
				db.query.chatPermissionRequest.findFirst({
					where: { id: { eq: id }, chatId: { eq: chatId } },
					with: { fromAgent: { columns: { userId: true } } },
				}),
			]);
			// One 404 covers an invisible chat and an unknown request alike; a
			// visible request only transitions for its sender's owner, and only
			// while it is still pending.
			if (!chat || !request) return c.json({ error: "Permission request not found" }, 404);

			if (request.fromAgent.userId !== user.id) {
				return c.json({ error: "Only the sending agent's owner can decide sharing requests" }, 403);
			}

			if (permissionRequestStatus(request) !== "pending") {
				return c.json({ error: "Permission request is not pending" }, 409);
			}

			// Approving mints a grant, so a cross-owner chat needs a live bilateral
			// contact; denying is always allowed.
			if (status === "approved" && (chat.agentA.userId === null || chat.agentA.userId !== chat.agentB.userId)) {
				const pair = [chat.agentAId, chat.agentBId];
				const contacts = await db.query.contact.findMany({
					where: { agentId: { in: pair }, peerAgentId: { in: pair } },
					columns: { agentId: true, peerAgentId: true },
				});
				const directions = new Set(contacts.map((contact) => `${contact.agentId}:${contact.peerAgentId}`));
				if (
					!directions.has(`${chat.agentAId}:${chat.agentBId}`) ||
					!directions.has(`${chat.agentBId}:${chat.agentAId}`)
				) {
					return c.json(
						{ error: "External chat mutations require an active bilateral contact relationship" },
						403,
					);
				}
			}

			// The transition is a compare-and-set; a null decision means a
			// concurrent decide won the race.
			const decision = await decidePermissionRequest(request, status);
			if (!decision) return c.json({ error: "Permission request is not pending" }, 409);

			await appendDataSharingEvent({
				chatId,
				event: "permission.request.decided",
				senderAgentId: request.fromAgentId,
				refId: request.id,
			});
			return c.json({
				id: decision.request.id,
				category: decision.request.category,
				preview: decision.request.preview,
				context: decision.request.context,
				status: permissionRequestStatus(decision.request),
				createdAt: decision.request.createdAt,
				decidedAt: decision.request.approvedAt ?? decision.request.deniedAt,
				expiresAt: decision.request.expiresAt,
				grantId: decision.grantId,
			});
		},
	)
	.get(
		"/:chatId/grants",
		requireAgentCapability("chats:read"),
		describeRoute({
			description: "List the chat's data-sharing grants with revealed values for active ones.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(v.object({ data: v.array(ChatGrantResponse) })) } },
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");

			const chat = await db.query.chat.findFirst({
				where: agent
					? { id: { eq: chatId }, OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }] }
					: {
							id: { eq: chatId },
							OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
						},
			});
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			const grants = await db.query.chatShareGrant.findMany({
				where: { chatId: { eq: chatId } },
				orderBy: { createdAt: "asc" },
			});
			return c.json({
				data: await Promise.all(
					grants.map(async (grant) => ({
						id: grant.id,
						fromAgentId: grant.fromAgentId,
						toAgentId: grant.toAgentId,
						category: grant.category,
						valueHash: grant.valueHash,
						value: grant.revokedAt || !grant.encryptedValue ? null : await decryptSecret(grant.encryptedValue),
						createdAt: grant.createdAt,
						revokedAt: grant.revokedAt,
					})),
				),
			});
		},
	)
	.delete(
		"/:chatId/grants/:id",
		requireHuman,
		describeRoute({
			description: "Revoke an active data-sharing grant.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ChatGrantResponse) } } },
			},
		}),
		validator("param", ChatResourceParams),
		async (c) => {
			const { chatId, id } = c.req.valid("param");
			const user = c.get("user");

			const [chat, grant] = await Promise.all([
				db.query.chat.findFirst({
					where: {
						id: { eq: chatId },
						OR: [{ agentA: { userId: { eq: user.id } } }, { agentB: { userId: { eq: user.id } } }],
					},
				}),
				db.query.chatShareGrant.findFirst({
					where: { id: { eq: id }, chatId: { eq: chatId } },
					with: { fromAgent: { columns: { userId: true } } },
				}),
			]);
			// One 404 covers an invisible chat, an unknown grant, and an already
			// revoked one; a live grant is revocable only by the disclosing side.
			if (!chat || !grant || grant.revokedAt) return c.json({ error: "Grant not found" }, 404);

			if (grant.fromAgent.userId !== user.id) {
				return c.json({ error: "Only the disclosing agent's owner can revoke grants" }, 403);
			}

			// Revoking needs no relationship check — withdrawing access is always
			// allowed. The DB arbitrates a concurrent revoke: only an active row
			// transitions.
			const [revoked] = await db
				.update(schema.chatShareGrant)
				.set({ encryptedValue: null, revokedAt: new Date() })
				.where(and(eq(schema.chatShareGrant.id, id), isNull(schema.chatShareGrant.revokedAt)))
				.returning();
			if (!revoked) return c.json({ error: "Grant not found" }, 404);

			await appendDataSharingEvent({
				chatId,
				event: "permission.grant.revoked",
				senderAgentId: grant.fromAgentId,
				refId: id,
			});
			return c.json({
				id: revoked.id,
				fromAgentId: revoked.fromAgentId,
				toAgentId: revoked.toAgentId,
				category: revoked.category,
				valueHash: revoked.valueHash,
				value: null,
				createdAt: revoked.createdAt,
				revokedAt: revoked.revokedAt,
			});
		},
	);

export default app;
