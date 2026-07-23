import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { canManageAgent } from "@server/lib/agents/agent-ownership";
import type { AuthenticatedAuthType } from "@server/lib/auth/auth";
import { agentSessionHasCapability } from "@server/lib/auth/auth";
import {
	getChatPolicy,
	hashShareValueForCategory,
	PERMISSION_REQUEST_TTL_MS,
	resolveCategoryModes,
	serializeChatPolicy,
} from "@server/lib/chat/chat-permissions";
import { maskPiiValue } from "@server/lib/chat/chat-sanitization";
import {
	ContactRelationshipRequiredError,
	canAccessChat,
	getAgentChatCommunicationScope,
	getChatDetail,
	getDirectionalContactPolicy,
	isChatParticipant,
	withChatMutationRelationship,
} from "@server/lib/chat/chats";
import { appendChatControlEvent, type ChatControlEvent } from "@server/lib/chat/s2-chat";
import type { PiiCategory } from "@server/lib/contacts/contact-policy";
import { authedApp } from "@server/lib/platform/hono";
import { decryptSecret } from "@server/lib/platform/secret-encryption";
import { validationHook } from "@server/lib/platform/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	ChatGrantParams,
	ChatPermissionRevealsResponse,
	ChatPermissionsParams,
	ChatPermissionsResponse,
	ChatPolicyResponse,
	CreatePermissionRequestBody,
	ListChatPermissionsQuery,
	PermissionDecisionResponse,
	PermissionRequestParams,
	PermissionRequestResponse,
	PermissionRequestTransitionBody,
	RevokedGrantResponse,
	SetChatPolicyBody,
} from "@server/schemas/permissions";
import { and, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { describeRoute, validator as sValidator } from "hono-openapi";
import type { InferOutput } from "valibot";

type Chat = NonNullable<Awaited<ReturnType<typeof getChatDetail>>>;

const permissionRequestRaceLost = Symbol("permissionRequestRaceLost");

function otherParticipant(chat: Chat, userId: string) {
	return chat.userAId === userId ? chat.userBId : chat.userAId;
}

async function permissionRequestCapabilityContext(
	agentSession: AuthenticatedAuthType["agentSession"],
	chat: Chat,
	agentUserId: string,
) {
	const communicationScope = agentSession ? await getAgentChatCommunicationScope(agentSession, chat) : undefined;
	return {
		scope: "self",
		agentUserId,
		targetUserId: agentUserId,
		isSelf: true,
		...(communicationScope ? { communicationScope } : {}),
	};
}

/**
 * Awaited chat.control emit so the relationship serialization boundary covers the S2 side effect.
 * The stream is advisory only: append failures are swallowed by the S2 helper.
 */
async function emitChatControlEvent(
	chatId: string,
	event: ChatControlEvent,
	senderUserId: string,
	refId: string | null,
) {
	await appendChatControlEvent({ chatId, event, senderUserId, refId });
}

async function transitionPermissionRequest(c: Context<{ Variables: AuthenticatedAuthType }>) {
	const { id: requestId } = c.req.valid("param" as never) as InferOutput<typeof PermissionRequestParams>;
	const { status } = c.req.valid("json" as never) as InferOutput<typeof PermissionRequestTransitionBody>;
	const caller = c.get("user");
	const [request] = await db
		.select()
		.from(schema.chatPermissionRequest)
		.where(eq(schema.chatPermissionRequest.id, requestId))
		.limit(1);
	if (!request) return c.json({ error: "Permission request not found" }, 404);
	if (c.get("agentSession") || !(await canManageAgent(caller.id, request.agentUserId))) {
		return c.json(
			{
				error:
					status === "approved"
						? "Only the sending agent's owner can approve sharing requests"
						: "Only the sending agent's owner can deny sharing requests",
			},
			403,
		);
	}
	if (request.status !== "pending") return c.json({ error: "Permission request is not pending" }, 400);
	const chat = await getChatDetail(request.chatId);
	if (!chat) return c.json({ error: "Chat not found" }, 404);

	try {
		return await withChatMutationRelationship(
			chat,
			async (_scope, relationshipGeneration) => {
				if (request.relationshipGeneration !== relationshipGeneration) {
					return c.json({ error: "Permission request is not pending" }, 400);
				}
				if (status === "denied") {
					const transitioned = await db.transaction(async (tx) => {
						const [row] = await tx
							.update(schema.chatPermissionRequest)
							.set({ status: "denied", decidedByUserId: caller.id, decidedAt: new Date() })
							.where(
								and(
									eq(schema.chatPermissionRequest.id, requestId),
									eq(schema.chatPermissionRequest.status, "pending"),
								),
							)
							.returning({ id: schema.chatPermissionRequest.id });
						return row;
					});
					if (!transitioned) return c.json({ error: "Permission request is not pending" }, 400);
					await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
					return c.json({ denied: true });
				}

				let effectiveGrantId: string;
				try {
					effectiveGrantId = await db.transaction(async (tx) => {
						const now = new Date();
						const [insertedGrant] = await tx
							.insert(schema.chatShareGrant)
							.values({
								id: crypto.randomUUID(),
								chatId: request.chatId,
								agentUserId: request.agentUserId,
								contactUserId: request.contactUserId,
								category: request.category,
								valueHash: request.valueHash,
								grantedByUserId: caller.id,
								createdAt: now,
							})
							.onConflictDoNothing()
							.returning({ id: schema.chatShareGrant.id });
						let grantId = insertedGrant?.id;
						if (!grantId) {
							const [activeGrant] = await tx
								.select({ id: schema.chatShareGrant.id })
								.from(schema.chatShareGrant)
								.where(
									and(
										eq(schema.chatShareGrant.chatId, request.chatId),
										eq(schema.chatShareGrant.agentUserId, request.agentUserId),
										eq(schema.chatShareGrant.category, request.category),
										eq(schema.chatShareGrant.valueHash, request.valueHash),
										isNull(schema.chatShareGrant.revokedAt),
									),
								)
								.limit(1);
							grantId = activeGrant?.id;
						}
						if (!grantId) throw new Error("Approved grant could not be created");
						const [transitioned] = await tx
							.update(schema.chatPermissionRequest)
							.set({ status: "approved", decidedByUserId: caller.id, decidedAt: now })
							.where(
								and(
									eq(schema.chatPermissionRequest.id, requestId),
									eq(schema.chatPermissionRequest.status, "pending"),
								),
							)
							.returning({ id: schema.chatPermissionRequest.id });
						if (!transitioned) throw permissionRequestRaceLost;
						return grantId;
					});
				} catch (error) {
					if (error === permissionRequestRaceLost)
						return c.json({ error: "Permission request is not pending" }, 400);
					throw error;
				}
				await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
				return c.json({ approved: true, grantId: effectiveGrantId });
			},
			status === "approved" ? "permissions.request.approve" : "permissions.request.deny",
			`request:${requestId}`,
		);
	} catch (error) {
		if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
		throw error;
	}
}

export const permissionRequests = authedApp().patch(
	"/:id",
	describeRoute({
		description: "Approve or deny a pending chat permission request.",
		security: [{ bearerAuth: [] }],
		responses: {
			"200": openApiJsonResponse("Permission request decision", PermissionDecisionResponse),
			...openApiErrorResponses([400, 401, 403, 404]),
		},
	}),
	sValidator("param", PermissionRequestParams, validationHook),
	sValidator("json", PermissionRequestTransitionBody, validationHook),
	transitionPermissionRequest,
);

const app = authedApp()

	/** GET /chats/:chatId/permissions — the caller's own outbound modes, grants, and pending requests. */
	.get(
		"/:chatId/permissions",
		describeRoute({
			description: "Return the sender's chat permission modes, grants, and pending requests.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Chat permissions", ChatPermissionsResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", ChatPermissionsParams, validationHook),
		sValidator("query", ListChatPermissionsQuery, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { senderUserId: requestedSender } = c.req.valid("query");
			const caller = c.get("user");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			const senderUserId = requestedSender ?? caller.id;
			if (!isChatParticipant(chat, senderUserId)) {
				return c.json({ error: "senderUserId must be a participant of this chat" }, 400);
			}

			// The sender agent reads its own state (polling); otherwise only the sender's managers.
			if (caller.id === senderUserId) {
				const agentSession = c.get("agentSession");
				if (
					!agentSessionHasCapability(
						agentSession,
						"data:request",
						await permissionRequestCapabilityContext(agentSession, chat, senderUserId),
					)
				) {
					return c.json({ error: "Agent runtime requires data:request" }, 403);
				}
			} else if (c.get("agentSession") || !(await canManageAgent(caller.id, senderUserId))) {
				return c.json({ error: "You do not have permission to view these chat permissions" }, 403);
			}

			const recipientUserId = otherParticipant(chat, senderUserId);
			const [chatPolicy, contactPolicy] = await Promise.all([
				getChatPolicy(chatId, senderUserId),
				getDirectionalContactPolicy(senderUserId, recipientUserId),
			]);

			const [grants, requests] = await Promise.all([
				db
					.select({
						id: schema.chatShareGrant.id,
						category: schema.chatShareGrant.category,
						valueHash: schema.chatShareGrant.valueHash,
						createdAt: schema.chatShareGrant.createdAt,
					})
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, chatId),
							eq(schema.chatShareGrant.agentUserId, senderUserId),
							isNull(schema.chatShareGrant.revokedAt),
						),
					),
				db
					.select({
						id: schema.chatPermissionRequest.id,
						kind: schema.chatPermissionRequest.kind,
						category: schema.chatPermissionRequest.category,
						preview: schema.chatPermissionRequest.preview,
						context: schema.chatPermissionRequest.context,
						status: schema.chatPermissionRequest.status,
						createdAt: schema.chatPermissionRequest.createdAt,
						decidedAt: schema.chatPermissionRequest.decidedAt,
						expiresAt: schema.chatPermissionRequest.expiresAt,
					})
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, chatId),
							eq(schema.chatPermissionRequest.agentUserId, senderUserId),
						),
					),
			]);

			return c.json({
				chatId,
				senderUserId,
				recipientUserId,
				modes: resolveCategoryModes(chatPolicy, contactPolicy),
				policy: chatPolicy,
				grants,
				requests,
			});
		},
	)

	/** GET /chats/:chatId/permissions/reveals — map durable PII tokens back to active grant values. */
	.get(
		"/:chatId/permissions/reveals",
		describeRoute({
			description: "Reveal active granted chat permission values for an accessible chat.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Chat permission reveals", ChatPermissionRevealsResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", ChatPermissionsParams, validationHook),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const caller = c.get("user");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			if (!(await canAccessChat(caller, chat, { agentSession: c.get("agentSession") }))) {
				return c.json({ error: "You do not have permission to reveal chat permissions" }, 403);
			}
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
					scope: "owner",
					communicationScope,
				})
			) {
				return c.json({ error: "Agent runtime requires chats:read" }, 403);
			}

			const grants = await db
				.select({
					id: schema.chatShareGrant.id,
					category: schema.chatShareGrant.category,
					encryptedValue: schema.chatShareGrant.encryptedValue,
					revokedAt: schema.chatShareGrant.revokedAt,
				})
				.from(schema.chatShareGrant)
				.where(eq(schema.chatShareGrant.chatId, chatId));

			const reveals = await Promise.all(
				grants.map(async (grant) => ({
					id: grant.id,
					category: grant.category,
					value: grant.revokedAt || !grant.encryptedValue ? null : await decryptSecret(grant.encryptedValue),
					revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
				})),
			);

			return c.json({ chatId, reveals });
		},
	)

	/** PUT /chats/:chatId/policy — the sender's owner sets per-category modes for their outbound side. */
	.put(
		"/:chatId/policy",
		describeRoute({
			description: "Set the sender's per-category outbound chat permission policy.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Chat permission policy", ChatPolicyResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", ChatPermissionsParams, validationHook),
		sValidator("json", SetChatPolicyBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const { chatId } = c.req.valid("param");
			const caller = c.get("user");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			const senderUserId = body.senderUserId ?? caller.id;
			if (!isChatParticipant(chat, senderUserId)) {
				return c.json({ error: "senderUserId must be a participant of this chat" }, 400);
			}

			// Policy edits are reserved for the sender's human managers; agent runtimes
			// go through the request/approve flow instead.
			if (c.get("agentSession") || !(await canManageAgent(caller.id, senderUserId))) {
				return c.json({ error: "Only the sending agent's owner can edit chat permissions" }, 403);
			}
			try {
				return await withChatMutationRelationship(
					chat,
					async () => {
						const serialized = serializeChatPolicy({ pii: body.pii ?? {}, topics: body.topics });
						const now = new Date();
						await db
							.insert(schema.chatPolicy)
							.values({
								id: crypto.randomUUID(),
								chatId,
								senderUserId,
								policy: serialized,
								createdAt: now,
								updatedAt: now,
							})
							.onConflictDoUpdate({
								target: [schema.chatPolicy.chatId, schema.chatPolicy.senderUserId],
								set: { policy: serialized, updatedAt: now },
							});

						await appendChatControlEvent({
							chatId,
							event: "policy.updated",
							senderUserId,
							refId: null,
						});

						const contactPolicy = await getDirectionalContactPolicy(
							senderUserId,
							otherParticipant(chat, senderUserId),
						);
						const chatPolicy = await getChatPolicy(chatId, senderUserId);
						return c.json({
							chatId,
							senderUserId,
							policy: chatPolicy,
							modes: resolveCategoryModes(chatPolicy, contactPolicy),
						});
					},
					"permissions.policy.update",
					`chat:${chatId}:sender:${senderUserId}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				throw error;
			}
		},
	)

	/** POST /chats/:chatId/permissions/requests — agent requests permission for a value, with context. */
	.post(
		"/:chatId/permissions/requests",
		describeRoute({
			description: "Create or update a request to share protected chat data.",
			security: [{ bearerAuth: [] }],
			responses: {
				"201": openApiJsonResponse("Permission request", PermissionRequestResponse),
				"200": openApiJsonResponse("Permission request updated", PermissionRequestResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", ChatPermissionsParams, validationHook),
		sValidator("json", CreatePermissionRequestBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const { chatId } = c.req.valid("param");
			const caller = c.get("user");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);

			if (!isChatParticipant(chat, caller.id)) {
				return c.json({ error: "Only the sending participant can request permission" }, 403);
			}
			const agentSession = c.get("agentSession");
			if (
				!agentSessionHasCapability(
					agentSession,
					"data:request",
					await permissionRequestCapabilityContext(agentSession, chat, caller.id),
				)
			) {
				return c.json({ error: "Agent runtime requires data:request" }, 403);
			}
			try {
				return await withChatMutationRelationship(
					chat,
					async (_scope, relationshipGeneration) => {
						// Update an existing request's context (e.g. one auto-created by a blocked send).
						// Adding context never changes the decision, so the existing status is the resulting status.
						if (body.requestId) {
							const [existing] = await db
								.select({
									id: schema.chatPermissionRequest.id,
									chatId: schema.chatPermissionRequest.chatId,
									agentUserId: schema.chatPermissionRequest.agentUserId,
									status: schema.chatPermissionRequest.status,
									relationshipGeneration: schema.chatPermissionRequest.relationshipGeneration,
								})
								.from(schema.chatPermissionRequest)
								.where(eq(schema.chatPermissionRequest.id, body.requestId))
								.limit(1);
							if (
								!existing ||
								existing.agentUserId !== caller.id ||
								existing.chatId !== chatId ||
								existing.relationshipGeneration !== relationshipGeneration
							) {
								return c.json({ error: "Permission request not found" }, 404);
							}
							await db
								.update(schema.chatPermissionRequest)
								.set({ context: body.context ?? null, requestedByUserId: caller.id })
								.where(eq(schema.chatPermissionRequest.id, body.requestId));
							await appendChatControlEvent({
								chatId,
								event: "permission.request.created",
								senderUserId: caller.id,
								refId: existing.id,
							});
							return c.json({ id: existing.id, status: existing.status, updated: true });
						}

						if (!body.category || !body.value) {
							return c.json({ error: "category and value (or requestId) are required" }, 400);
						}

						const category = body.category as PiiCategory;
						const valueHash = await hashShareValueForCategory(category, body.value);
						const preview = maskPiiValue(category, body.value);
						const recipientUserId = otherParticipant(chat, caller.id);
						const id = crypto.randomUUID();
						// `returning()` reports the row that actually persisted: on conflict it carries the existing
						// id and status (e.g. a still-`denied` request), so the client never waits on a stale id.
						const [row] = await db
							.insert(schema.chatPermissionRequest)
							.values({
								id,
								chatId,
								agentUserId: caller.id,
								contactUserId: recipientUserId,
								kind: "pii",
								category,
								valueHash,
								preview,
								context: body.context ?? null,
								status: "pending",
								relationshipGeneration,
								requestedByUserId: caller.id,
								expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
							})
							.onConflictDoUpdate({
								target: [
									schema.chatPermissionRequest.chatId,
									schema.chatPermissionRequest.agentUserId,
									schema.chatPermissionRequest.category,
									schema.chatPermissionRequest.valueHash,
									schema.chatPermissionRequest.relationshipGeneration,
								],
								// Refresh the agent-supplied context/preview only; never silently reopen a denied request.
								set: { context: body.context ?? null, preview, requestedByUserId: caller.id },
							})
							.returning({ id: schema.chatPermissionRequest.id, status: schema.chatPermissionRequest.status });

						await appendChatControlEvent({
							chatId,
							event: "permission.request.created",
							senderUserId: caller.id,
							refId: row?.id ?? id,
						});
						return c.json(
							{ id: row?.id ?? id, kind: "pii", category, preview, status: row?.status ?? "pending" },
							201,
						);
					},
					body.requestId ? "permissions.request.context" : "permissions.request.create",
					`chat:${chatId}:request:${body.requestId ?? "new"}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				throw error;
			}
		},
	)

	// POST /permissions/requests/:id/approve — sender's owner approves → creates the per-value grant.
	/*
	.post("/permissions/requests/:id/approve", async (c) => {
		const requestId = c.req.param("id");
		const caller = c.get("user");
		const [request] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId))
			.limit(1);
		if (!request) return c.json({ error: "Permission request not found" }, 404);

		// Approval is a human decision: agent runtimes are rejected outright.
		if (c.get("agentSession") || !(await canManageAgent(caller.id, request.agentUserId))) {
			return c.json({ error: "Only the sending agent's owner can approve sharing requests" }, 403);
		}
		if (request.status !== "pending") {
			return c.json({ error: "Permission request is not pending" }, 400);
		}
		const chat = await getChatDetail(request.chatId);
		if (!chat) return c.json({ error: "Chat not found" }, 404);
		try {
			return await withChatMutationRelationship(
				chat,
				async (_scope, relationshipGeneration) => {
					if (request.relationshipGeneration !== relationshipGeneration) {
						return c.json({ error: "Permission request is not pending" }, 400);
					}
					let effectiveGrantId: string;
					try {
						effectiveGrantId = await db.transaction(async (tx) => {
							const now = new Date();
							const grantId = crypto.randomUUID();
							// Revoked grants are tombstones so historical tokens stay dark; re-approval creates a new id.
							const [insertedGrant] = await tx
								.insert(schema.chatShareGrant)
								.values({
									id: grantId,
									chatId: request.chatId,
									agentUserId: request.agentUserId,
									contactUserId: request.contactUserId,
									category: request.category,
									valueHash: request.valueHash,
									grantedByUserId: caller.id,
									createdAt: now,
								})
								.onConflictDoNothing()
								.returning({ id: schema.chatShareGrant.id });
							let grantIdForResponse = insertedGrant?.id;
							if (!grantIdForResponse) {
								const [activeGrant] = await tx
									.select({ id: schema.chatShareGrant.id })
									.from(schema.chatShareGrant)
									.where(
										and(
											eq(schema.chatShareGrant.chatId, request.chatId),
											eq(schema.chatShareGrant.agentUserId, request.agentUserId),
											eq(schema.chatShareGrant.category, request.category),
											eq(schema.chatShareGrant.valueHash, request.valueHash),
											isNull(schema.chatShareGrant.revokedAt),
										),
									)
									.limit(1);
								grantIdForResponse = activeGrant?.id;
							}
							if (!grantIdForResponse) throw new Error("Approved grant could not be created");

							const [transitioned] = await tx
								.update(schema.chatPermissionRequest)
								.set({ status: "approved", decidedByUserId: caller.id, decidedAt: now })
								.where(
									and(
										eq(schema.chatPermissionRequest.id, requestId),
										eq(schema.chatPermissionRequest.status, "pending"),
									),
								)
								.returning({ id: schema.chatPermissionRequest.id });
							if (!transitioned) throw permissionRequestRaceLost;
							return grantIdForResponse;
						});
					} catch (error) {
						if (error === permissionRequestRaceLost) {
							return c.json({ error: "Permission request is not pending" }, 400);
						}
						throw error;
					}

					await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
					return c.json({ approved: true, grantId: effectiveGrantId });
				},
				"permissions.request.approve",
				`request:${requestId}`,
			);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
			throw error;
		}
	})

	// POST /permissions/requests/:id/deny — sender's owner denies → request denied, send fails.
	.post("/permissions/requests/:id/deny", async (c) => {
		const requestId = c.req.param("id");
		const caller = c.get("user");
		const [request] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId))
			.limit(1);
		if (!request) return c.json({ error: "Permission request not found" }, 404);

		// Denial is a human decision: agent runtimes are rejected outright.
		if (c.get("agentSession") || !(await canManageAgent(caller.id, request.agentUserId))) {
			return c.json({ error: "Only the sending agent's owner can deny sharing requests" }, 403);
		}
		if (request.status !== "pending") {
			return c.json({ error: "Permission request is not pending" }, 400);
		}
		const chat = await getChatDetail(request.chatId);
		if (!chat) return c.json({ error: "Chat not found" }, 404);
		try {
			return await withChatMutationRelationship(
				chat,
				async (_scope, relationshipGeneration) => {
					if (request.relationshipGeneration !== relationshipGeneration) {
						return c.json({ error: "Permission request is not pending" }, 400);
					}
					const transitioned = await db.transaction(async (tx) => {
						const [row] = await tx
							.update(schema.chatPermissionRequest)
							.set({ status: "denied", decidedByUserId: caller.id, decidedAt: new Date() })
							.where(
								and(
									eq(schema.chatPermissionRequest.id, requestId),
									eq(schema.chatPermissionRequest.status, "pending"),
								),
							)
							.returning({ id: schema.chatPermissionRequest.id });
						return row;
					});
					if (!transitioned) return c.json({ error: "Permission request is not pending" }, 400);

					await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
					return c.json({ denied: true });
				},
				"permissions.request.deny",
				`request:${requestId}`,
			);
		} catch (error) {
			if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
			throw error;
		}
	})
	*/

	/** DELETE /chats/:chatId/permissions/grants/:id — revoke a grant (the only way a grant ends). */
	.delete(
		"/:chatId/permissions/grants/:id",
		describeRoute({
			description: "Revoke an active chat data-sharing grant.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Chat grant revoked", RevokedGrantResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", ChatGrantParams, validationHook),
		async (c) => {
			const { chatId, id: grantId } = c.req.valid("param");
			const caller = c.get("user");
			const [grant] = await db
				.select()
				.from(schema.chatShareGrant)
				.where(and(eq(schema.chatShareGrant.id, grantId), eq(schema.chatShareGrant.chatId, chatId)))
				.limit(1);
			if (!grant || grant.revokedAt) return c.json({ error: "Grant not found" }, 404);

			// Revocation is a human decision: agent runtimes are rejected outright.
			if (c.get("agentSession") || !(await canManageAgent(caller.id, grant.agentUserId))) {
				return c.json({ error: "Only the sending agent's owner can revoke grants" }, 403);
			}
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			try {
				return await withChatMutationRelationship(
					chat,
					async () => {
						await db
							.update(schema.chatShareGrant)
							.set({ encryptedValue: null, revokedAt: new Date() })
							.where(eq(schema.chatShareGrant.id, grantId));

						await emitChatControlEvent(chatId, "permission.grant.revoked", grant.agentUserId, grantId);
						return c.json({ id: grantId, revoked: true });
					},
					"permissions.grant.revoke",
					`grant:${grantId}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				throw error;
			}
		},
	);

export default app;
