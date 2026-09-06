import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { committedGrantProof } from "@server/features/chat/grant-proof";
import { appendDataSharingEvent } from "@server/features/data-sharing/events";
import { getRecipientGrantCiphertext, getSenderGrantCiphertext } from "@server/features/data-sharing/grant-reveals";
import { resolveCategoryModes } from "@server/features/data-sharing/pii";
import {
	createPermissionRequest,
	decidePermissionRequest,
	permissionRequestSelection,
} from "@server/features/data-sharing/requests";
import { createS2Basin } from "@server/infra/s2";
import { decryptSecret } from "@server/infra/secret-encryption";
import { ChatIdParam } from "@server/schemas/chats";
import {
	ChatGrantListResponse,
	ChatGrantResponse,
	ChatPolicyParams,
	ChatPolicyResponse,
	ChatResourceParams,
	CreatePermissionRequestBody,
	DecidePermissionRequestBody,
	PermissionRequestDecisionResponse,
	PermissionRequestListResponse,
	PermissionRequestResponse,
	SetChatPolicyBody,
	UpdatePermissionRequestBody,
} from "@server/schemas/permissions";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const app = new Hono<{
	Variables: AuthenticatedAuthType;
}>()
	.use("*", requireAuth)

	/*
	 * Get chat policy
	 */
	.get(
		"/:chatId/policies/:agentId",
		requireAgentCapability("chats:read"),
		describeRoute({
			description: "Get the sender's outbound data-sharing policy and resolved per-category modes.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatPolicyResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatPolicyParams),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { chatId, agentId } = c.req.valid("param");

			// Agents may only read their own outbound policy.
			if (agent && agent.id !== agentId) {
				return c.json({ error: "Chat policy not found" }, 404);
			}

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: agent
						? [
								{
									agentAId: {
										eq: agent.id,
									},
								},
								{
									agentBId: {
										eq: agent.id,
									},
								},
							]
						: [
								{
									agentAId: {
										eq: agentId,
									},
									agentA: {
										userId: {
											eq: user.id,
										},
									},
								},
								{
									agentBId: {
										eq: agentId,
									},
									agentB: {
										userId: {
											eq: user.id,
										},
									},
								},
							],
				},
				columns: {
					agentAId: true,
					agentBId: true,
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

			if (!chat || (agentId !== chat.agentAId && agentId !== chat.agentBId)) {
				return c.json({ error: "Chat policy not found" }, 404);
			}

			const senderIsAgentA = chat.agentAId === agentId;
			const senderUserId = senderIsAgentA ? chat.agentA.userId : chat.agentB.userId;
			const recipientUserId = senderIsAgentA ? chat.agentB.userId : chat.agentA.userId;
			const recipientAgentId = senderIsAgentA ? chat.agentBId : chat.agentAId;

			const [chatPolicy, connectionPreference] = await Promise.all([
				db.query.chatPolicy.findFirst({
					where: {
						chatId: { eq: chatId },
						senderAgentId: {
							eq: agentId,
						},
					},
					columns: {
						policy: true,
					},
				}),

				senderUserId && recipientUserId && senderUserId !== recipientUserId
					? db.query.connectionPreference.findFirst({
							where: {
								userId: {
									eq: senderUserId,
								},
								peerUserId: {
									eq: recipientUserId,
								},
							},
							columns: {
								policy: true,
							},
						})
					: Promise.resolve(undefined),
			]);

			const policy = chatPolicy?.policy ?? null;
			const connectionPolicy = connectionPreference?.policy ?? null;

			return c.json({
				chatId,
				senderAgentId: agentId,
				recipientAgentId,
				policy,
				modes: resolveCategoryModes(policy, connectionPolicy),
			});
		},
	)

	/*
	 * Set chat policy
	 */
	.put(
		"/:chatId/policies/:agentId",
		requireHuman,
		describeRoute({
			description: "Set the sender's outbound data-sharing policy.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatPolicyResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatPolicyParams),
		validator("json", SetChatPolicyBody),
		async (c) => {
			const user = c.get("user");

			const { chatId, agentId } = c.req.valid("param");
			const policy = c.req.valid("json");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: [
						{
							agentAId: { eq: agentId },
							agentA: {
								userId: {
									eq: user.id,
								},
							},
						},
						{
							agentBId: { eq: agentId },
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
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat policy not found" }, 404);
			}

			if (!chat.agentA.userId || !chat.agentB.userId) {
				return c.json(
					{
						error: "Chat participants are unavailable",
					},
					403,
				);
			}

			const crossOwner = chat.agentA.userId !== chat.agentB.userId;

			if (crossOwner && !(await canAgentsInteractWithRelationships(chat.agentA, chat.agentB))) {
				return c.json(
					{
						error: "Chat participants are not mutually visible",
					},
					403,
				);
			}

			const senderIsAgentA = chat.agentAId === agentId;

			const senderUserId = senderIsAgentA ? chat.agentA.userId : chat.agentB.userId;

			const recipientUserId = senderIsAgentA ? chat.agentB.userId : chat.agentA.userId;

			const recipientAgentId = senderIsAgentA ? chat.agentBId : chat.agentAId;

			const encodedPolicy = toJsonb(policy);
			const [updated] = await db
				.insert(schema.chatPolicy)
				.values({
					chatId,
					senderAgentId: agentId,
					policy: encodedPolicy,
				})
				.onConflictDoUpdate({
					target: [schema.chatPolicy.chatId, schema.chatPolicy.senderAgentId],
					set: {
						policy: encodedPolicy,
						updatedAt: new Date(),
					},
				})
				.returning({
					policy: schema.chatPolicy.policy,
				});

			const connectionPreference =
				senderUserId === recipientUserId
					? null
					: await db.query.connectionPreference.findFirst({
							where: {
								userId: {
									eq: senderUserId,
								},
								peerUserId: {
									eq: recipientUserId,
								},
							},
							columns: {
								policy: true,
							},
						});

			await appendDataSharingEvent({
				chatId,
				event: "policy.updated",
				senderAgentId: agentId,
			});

			return c.json({
				chatId,
				senderAgentId: agentId,
				recipientAgentId,
				policy: updated.policy,
				modes: resolveCategoryModes(updated.policy, connectionPreference?.policy ?? null),
			});
		},
	)

	/*
	 * List permission requests
	 */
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
						"application/json": {
							schema: resolver(PermissionRequestListResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: agent
					? {
							id: { eq: chatId },
							OR: [
								{
									agentAId: {
										eq: agent.id,
									},
								},
								{
									agentBId: {
										eq: agent.id,
									},
								},
							],
						}
					: {
							id: { eq: chatId },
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
				columns: {
					id: true,
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			const requests = await db
				.select(permissionRequestSelection)
				.from(schema.chatPermissionRequest)
				.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.chatPermissionRequest.fromAgentId))
				.where(
					and(
						eq(schema.chatPermissionRequest.chatId, chatId),
						agent
							? eq(schema.chatPermissionRequest.fromAgentId, agent.id)
							: eq(schema.agentProfile.userId, user.id),
					),
				)
				.orderBy(schema.chatPermissionRequest.createdAt);

			return c.json({
				data: requests,
			});
		},
	)

	/*
	 * Create permission request
	 */
	.post(
		"/:chatId/permission-requests",
		requireAgent,
		requireAgentCapability("data:request", false),
		describeRoute({
			description: "Create a request to share protected data with the chat peer.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Existing request",
					content: {
						"application/json": {
							schema: resolver(PermissionRequestResponse),
						},
					},
				},
				201: {
					description: "Created request",
					content: {
						"application/json": {
							schema: resolver(PermissionRequestResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		validator("json", CreatePermissionRequestBody),
		async (c) => {
			const agent = c.get("agent")!;

			const { chatId } = c.req.valid("param");
			const { category, value, context } = c.req.valid("json");

			const chat = await db.query.chat.findFirst({
				where: {
					id: { eq: chatId },
					OR: [{ agentAId: { eq: agent.id } }, { agentBId: { eq: agent.id } }],
				},
				with: {
					agentA: {
						columns: {
							id: true,
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
					agentB: {
						columns: {
							id: true,
							userId: true,
							organizationId: true,
							visibility: true,
						},
					},
				},
			});

			if (!chat) {
				return c.json({ error: "Chat not found" }, 404);
			}

			if (!chat.agentA.userId || !chat.agentB.userId) {
				return c.json(
					{
						error: "Chat participants are unavailable",
					},
					403,
				);
			}

			const crossOwner = chat.agentA.userId !== chat.agentB.userId;

			if (crossOwner && !(await canAgentsInteractWithRelationships(chat.agentA, chat.agentB))) {
				return c.json(
					{
						error: "Chat participants are not mutually visible",
					},
					403,
				);
			}

			const toAgentId = chat.agentAId === agent.id ? chat.agentBId : chat.agentAId;

			const result = await createPermissionRequest({
				chatId,
				fromAgentId: agent.id,
				toAgentId,
				category,
				value,
				context,
			});

			await appendDataSharingEvent({
				chatId,
				event: "permission.request.created",
				senderAgentId: agent.id,
				refId: result.row.id,
			});

			return c.json(result.row, result.created ? 201 : 200);
		},
	)

	/*
	 * Update permission request context
	 */
	.put(
		"/:chatId/permission-requests/:id",
		requireAgent,
		requireAgentCapability("data:request", false),
		describeRoute({
			description: "Replace the context on the caller's own pending data-sharing permission request.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(PermissionRequestResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatResourceParams),
		validator("json", UpdatePermissionRequestBody),
		async (c) => {
			const agent = c.get("agent")!;
			const { chatId, id } = c.req.valid("param");
			const { context } = c.req.valid("json");

			/*
			 * Updating context does not disclose or approve data, so
			 * connectivity does not need to be re-checked here.
			 */
			const [updated] = await db
				.update(schema.chatPermissionRequest)
				.set({
					context: context ?? null,
				})
				.where(
					and(
						eq(schema.chatPermissionRequest.id, id),
						eq(schema.chatPermissionRequest.chatId, chatId),
						eq(schema.chatPermissionRequest.fromAgentId, agent.id),
						eq(schema.chatPermissionRequest.status, "pending"),
						or(
							isNull(schema.chatPermissionRequest.expiresAt),
							gt(schema.chatPermissionRequest.expiresAt, sql`now()`),
						),
					),
				)
				.returning({
					id: schema.chatPermissionRequest.id,
				});

			if (!updated) {
				return c.json(
					{
						error: "Permission request not found",
					},
					404,
				);
			}

			const [request] = await db
				.select(permissionRequestSelection)
				.from(schema.chatPermissionRequest)
				.where(eq(schema.chatPermissionRequest.id, updated.id))
				.limit(1);

			if (!request) {
				throw new Error("Updated permission request could not be resolved");
			}

			await appendDataSharingEvent({
				chatId,
				event: "permission.request.updated",
				senderAgentId: agent.id,
				refId: request.id,
			});

			return c.json(request);
		},
	)

	/*
	 * Get permission request
	 */
	.get(
		"/:chatId/permission-requests/:id",
		requireAgentCapability("data:request"),
		describeRoute({
			description: "Get one data-sharing permission request.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(PermissionRequestResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatResourceParams),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { chatId, id } = c.req.valid("param");

			const [request] = await db
				.select(permissionRequestSelection)
				.from(schema.chatPermissionRequest)
				.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.chatPermissionRequest.fromAgentId))
				.where(
					and(
						eq(schema.chatPermissionRequest.id, id),
						eq(schema.chatPermissionRequest.chatId, chatId),
						agent
							? eq(schema.chatPermissionRequest.fromAgentId, agent.id)
							: eq(schema.agentProfile.userId, user.id),
					),
				)
				.limit(1);

			if (!request) {
				return c.json(
					{
						error: "Permission request not found",
					},
					404,
				);
			}

			return c.json(request);
		},
	)

	/*
	 * Decide permission request
	 */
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
							schema: resolver(PermissionRequestDecisionResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatResourceParams),
		validator("json", DecidePermissionRequestBody),
		async (c) => {
			const user = c.get("user");

			const { chatId, id } = c.req.valid("param");
			const { status } = c.req.valid("json");

			/*
			 * A human may only decide requests originating from an
			 * agent they own.
			 */
			const request = await db.query.chatPermissionRequest.findFirst({
				where: {
					id: { eq: id },
					chatId: { eq: chatId },
					fromAgent: {
						userId: {
							eq: user.id,
						},
					},
				},
			});

			if (!request) {
				return c.json(
					{
						error: "Permission request not found",
					},
					404,
				);
			}

			/*
			 * Approval requires the relationship to still permit
			 * cross-user data sharing. Denial is always allowed.
			 */
			if (status === "approved") {
				const chat = await db.query.chat.findFirst({
					where: {
						id: { eq: chatId },
					},
					with: {
						agentA: {
							columns: {
								id: true,
								userId: true,
								organizationId: true,
								visibility: true,
							},
						},
						agentB: {
							columns: {
								id: true,
								userId: true,
								organizationId: true,
								visibility: true,
							},
						},
					},
				});

				if (!chat) {
					return c.json(
						{
							error: "Permission request not found",
						},
						404,
					);
				}

				if (!chat.agentA.userId || !chat.agentB.userId) {
					return c.json(
						{
							error: "Chat participants are unavailable",
						},
						403,
					);
				}

				const crossOwner = chat.agentA.userId !== chat.agentB.userId;

				if (crossOwner && !(await canAgentsInteractWithRelationships(chat.agentA, chat.agentB))) {
					return c.json(
						{
							error: "Chat participants are not mutually visible",
						},
						403,
					);
				}
			}

			/*
			 * The helper performs the actual pending/unexpired CAS.
			 */
			const decision = await decidePermissionRequest(request, status);

			if (!decision) {
				return c.json(
					{
						error: "Permission request is not pending",
					},
					409,
				);
			}

			const [updated] = await db
				.select(permissionRequestSelection)
				.from(schema.chatPermissionRequest)
				.where(eq(schema.chatPermissionRequest.id, decision.request.id))
				.limit(1);

			if (!updated) {
				throw new Error("Decided permission request could not be resolved");
			}

			await appendDataSharingEvent({
				chatId,
				event: "permission.request.decided",
				senderAgentId: request.fromAgentId,
				refId: request.id,
			});

			return c.json({
				...updated,
				grantId: decision.grantId,
			});
		},
	)

	/*
	 * List grants
	 */
	.get(
		"/:chatId/grants",
		requireAgentCapability("chats:read"),
		describeRoute({
			description: "List the chat's data-sharing grants.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatGrantListResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatIdParam),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { chatId } = c.req.valid("param");

			const chat = await db.query.chat.findFirst({
				where: agent
					? {
							id: { eq: chatId },
							OR: [
								{
									agentAId: {
										eq: agent.id,
									},
								},
								{
									agentBId: {
										eq: agent.id,
									},
								},
							],
						}
					: {
							id: { eq: chatId },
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
				columns: {
					agentAId: true,
					agentBId: true,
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

			const grants = await db.query.chatShareGrant.findMany({
				where: {
					chatId: { eq: chatId },
				},
				columns: {
					id: true,
					fromAgentId: true,
					toAgentId: true,
					category: true,
					valueHash: true,
					encryptedValue: true,
					createdAt: true,
					revokedAt: true,
				},
				orderBy: {
					createdAt: "asc",
				},
			});

			const data = await Promise.all(
				grants.map(async (grant) => {
					const fromUserId = grant.fromAgentId === chat.agentAId ? chat.agentA.userId : chat.agentB.userId;

					const toUserId = grant.toAgentId === chat.agentAId ? chat.agentA.userId : chat.agentB.userId;

					const isSender = agent ? agent.id === grant.fromAgentId : fromUserId === user.id;

					const isRecipient = agent ? agent.id === grant.toAgentId : toUserId === user.id;

					let ciphertext = isSender ? getSenderGrantCiphertext(grant.encryptedValue) : null;
					if (!isSender && isRecipient && grant.revokedAt === null) {
						const proof = await committedGrantProof(createS2Basin(), { ...grant, chatId });
						// S2 I/O may take time: revocation is checked again immediately before decryption.
						const current = proof
							? await db.query.chatShareGrant.findFirst({ where: { id: { eq: grant.id } } })
							: null;
						if (
							current &&
							current.revokedAt === null &&
							current.chatId === chatId &&
							current.fromAgentId === grant.fromAgentId &&
							current.toAgentId === grant.toAgentId
						) {
							ciphertext =
								proof !== "legacy"
									? getSenderGrantCiphertext(current.encryptedValue)
									: getRecipientGrantCiphertext(current.encryptedValue);
						}
					}

					const { encryptedValue: _, ...response } = grant;

					return {
						...response,
						value: ciphertext ? await decryptSecret(ciphertext) : null,
					};
				}),
			);

			return c.json({ data });
		},
	)

	/*
	 * Revoke grant
	 */
	.delete(
		"/:chatId/grants/:id",
		requireHuman,
		describeRoute({
			description: "Revoke an active data-sharing grant.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ChatGrantResponse),
						},
					},
				},
			},
		}),
		validator("param", ChatResourceParams),
		async (c) => {
			const user = c.get("user");
			const { chatId, id } = c.req.valid("param");

			const grant = await db.query.chatShareGrant.findFirst({
				where: {
					id: { eq: id },
					chatId: { eq: chatId },
					revokedAt: { isNull: true },
					fromAgent: {
						userId: {
							eq: user.id,
						},
					},
				},
				columns: {
					id: true,
				},
			});

			if (!grant) {
				return c.json({ error: "Grant not found" }, 404);
			}

			const [revoked] = await db
				.update(schema.chatShareGrant)
				.set({
					revokedAt: new Date(),
				})
				.where(and(eq(schema.chatShareGrant.id, grant.id), isNull(schema.chatShareGrant.revokedAt)))
				.returning({
					id: schema.chatShareGrant.id,
					fromAgentId: schema.chatShareGrant.fromAgentId,
					toAgentId: schema.chatShareGrant.toAgentId,
					category: schema.chatShareGrant.category,
					valueHash: schema.chatShareGrant.valueHash,
					createdAt: schema.chatShareGrant.createdAt,
					revokedAt: schema.chatShareGrant.revokedAt,
				});

			if (!revoked) {
				return c.json({ error: "Grant not found" }, 404);
			}

			await appendDataSharingEvent({
				chatId,
				event: "permission.grant.revoked",
				senderAgentId: revoked.fromAgentId,
				refId: revoked.id,
			});

			return c.json({
				...revoked,
				value: null,
			});
		},
	);

export default app;
