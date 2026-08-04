import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType, HumanAuthType } from "@server/features/auth";
import { agentHasCapability, requireAuth, requireHuman } from "@server/features/auth";
import {
	ContactRelationshipRequiredError,
	canHumanAccessChat,
	canManageChatAgent,
	getChatDetail,
	getDirectionalContactPolicy,
	isChatParticipant,
	otherParticipant,
	withChatMutationRelationship,
} from "@server/features/chat/access";
import type { PiiCategory } from "@server/features/contacts/contact-policy";
import { appendDataSharingEvent } from "@server/features/data-sharing/events";
import { getChatPolicy, resolveCategoryModes, setChatPolicy } from "@server/features/data-sharing/policy";
import {
	createPermissionRequest,
	decidePermissionRequest,
	permissionRequestStatus,
} from "@server/features/data-sharing/requests";
import { decryptSecret } from "@server/infra/secret-encryption";
import {
	ChatGrantParams,
	ChatPermissionsParams,
	CreatePermissionRequestBody,
	ListChatPermissionsQuery,
	PermissionRequestParams,
	PermissionRequestTransitionBody,
	SetChatPolicyBody,
} from "@server/schemas/permissions";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";

function description(value: string) {
	return describeRoute({ description: value });
}

export const permissionRequests = new Hono<{ Variables: HumanAuthType }>()
	.use("*", requireAuth, requireHuman)
	.patch(
		"/:id",
		description("Approve or deny a pending chat permission request."),
		validator("param", PermissionRequestParams),
		validator("json", PermissionRequestTransitionBody),
		async (c) => {
			const { id } = c.req.valid("param");
			const { status } = c.req.valid("json");
			const decision = await decidePermissionRequest({ callerUserId: c.get("user").id, requestId: id, status });
			if ("fail" in decision) {
				switch (decision.fail) {
					case "not_found":
						return c.json({ error: "Permission request not found" }, 404);
					case "forbidden":
						return c.json({ error: `Only the sending agent's owner can ${status} sharing requests` }, 403);
					case "not_pending":
						return c.json({ error: "Permission request is not pending" }, 400);
					case "chat_missing":
						return c.json({ error: "Chat not found" }, 404);
					case "relationship_required":
						return c.json({ error: decision.message }, 403);
				}
			}
			return decision.ok === "approved"
				? c.json({ approved: true, grantId: decision.grantId })
				: c.json({ denied: true });
		},
	);

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/:chatId/permissions",
		description("Return the sender's chat permission modes, grants, and pending requests."),
		validator("param", ChatPermissionsParams),
		validator("query", ListChatPermissionsQuery),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const { senderAgentId: requestedSender } = c.req.valid("query");
			const user = c.get("user");
			const agent = c.get("agent");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			if (agent && requestedSender && requestedSender !== agent.id) {
				return c.json({ error: "Agent callers can only inspect their own permissions" }, 403);
			}
			const senderAgentId = agent?.id ?? requestedSender;
			if (!senderAgentId) return c.json({ error: "senderAgentId is required for human callers" }, 400);
			if (!isChatParticipant(chat, senderAgentId)) {
				return c.json({ error: "senderAgentId must be a participant of this chat" }, 400);
			}
			if (agent) {
				if (!agentHasCapability(agent, "data:request", false)) {
					return c.json({ error: "Agent runtime requires data:request" }, 403);
				}
			} else if (!(await canManageChatAgent(user.id, senderAgentId))) {
				return c.json({ error: "You do not have permission to view these chat permissions" }, 403);
			}

			const recipientAgentId = otherParticipant(chat, senderAgentId);
			const [chatPolicy, contactPolicy, grants, requests] = await Promise.all([
				getChatPolicy(chatId, senderAgentId),
				getDirectionalContactPolicy(senderAgentId, recipientAgentId),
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
							eq(schema.chatShareGrant.fromAgentId, senderAgentId),
							isNull(schema.chatShareGrant.revokedAt),
						),
					),
				db
					.select()
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, chatId),
							eq(schema.chatPermissionRequest.fromAgentId, senderAgentId),
						),
					),
			]);

			return c.json({
				chatId,
				senderAgentId,
				recipientAgentId,
				modes: resolveCategoryModes(chatPolicy, contactPolicy),
				policy: chatPolicy,
				grants,
				requests: requests.map((request) => ({
					id: request.id,
					kind: "pii" as const,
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
	.get(
		"/:chatId/permissions/reveals",
		description("Reveal active granted values for an accessible chat."),
		validator("param", ChatPermissionsParams),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const user = c.get("user");
			const agent = c.get("agent");
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			const allowed = agent ? isChatParticipant(chat, agent.id) : await canHumanAccessChat(user.id, chat);
			if (!allowed) return c.json({ error: "You do not have permission to reveal chat permissions" }, 403);
			if (agent && !agentHasCapability(agent, "chats:read", false)) {
				return c.json({ error: "Agent runtime requires chats:read" }, 403);
			}
			const grants = await db.select().from(schema.chatShareGrant).where(eq(schema.chatShareGrant.chatId, chatId));
			const reveals = await Promise.all(
				grants.map(async (grant) => ({
					id: grant.id,
					category: grant.category,
					value: grant.revokedAt || !grant.encryptedValue ? null : await decryptSecret(grant.encryptedValue),
					revokedAt: grant.revokedAt?.toISOString() ?? null,
				})),
			);
			return c.json({ chatId, reveals });
		},
	)
	.put(
		"/:chatId/policy",
		description("Set the sender's per-category outbound chat permission policy."),
		validator("param", ChatPermissionsParams),
		validator("json", SetChatPolicyBody),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const body = c.req.valid("json");
			const user = c.get("user");
			if (c.get("agent")) return c.json({ error: "Only human managers can edit chat permissions" }, 403);
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			if (!body.senderAgentId) return c.json({ error: "senderAgentId is required" }, 400);
			if (!isChatParticipant(chat, body.senderAgentId)) {
				return c.json({ error: "senderAgentId must be a participant of this chat" }, 400);
			}
			if (!(await canManageChatAgent(user.id, body.senderAgentId))) {
				return c.json({ error: "Only the sending agent's owner can edit chat permissions" }, 403);
			}
			try {
				return await withChatMutationRelationship(
					chat,
					async () => {
						const policy = await setChatPolicy(chatId, body.senderAgentId as string, {
							pii: body.pii ?? {},
							topics: body.topics,
						});
						await appendDataSharingEvent({
							chatId,
							event: "policy.updated",
							senderAgentId: body.senderAgentId as string,
						});
						const contactPolicy = await getDirectionalContactPolicy(
							body.senderAgentId as string,
							otherParticipant(chat, body.senderAgentId as string),
						);
						return c.json({
							chatId,
							senderAgentId: body.senderAgentId as string,
							policy,
							modes: resolveCategoryModes(policy, contactPolicy),
						});
					},
					"permissions.policy.update",
					`chat:${chatId}:sender:${body.senderAgentId}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				throw error;
			}
		},
	)
	.post(
		"/:chatId/permissions/requests",
		description("Create or update a request to share protected chat data."),
		validator("param", ChatPermissionsParams),
		validator("json", CreatePermissionRequestBody),
		async (c) => {
			const { chatId } = c.req.valid("param");
			const body = c.req.valid("json");
			const agent = c.get("agent");
			if (!agent) return c.json({ error: "Only agent runtimes can request permission" }, 403);
			if (!agentHasCapability(agent, "data:request", false)) {
				return c.json({ error: "Agent runtime requires data:request" }, 403);
			}
			const chat = await getChatDetail(chatId);
			if (!chat) return c.json({ error: "Chat not found" }, 404);
			if (!isChatParticipant(chat, agent.id)) {
				return c.json({ error: "Only the sending participant can request permission" }, 403);
			}
			try {
				return await withChatMutationRelationship(
					chat,
					async (_scope, relationshipGeneration) => {
						if (body.requestId) {
							const request = await db.query.chatPermissionRequest.findFirst({
								where: { id: { eq: body.requestId }, chatId: { eq: chatId }, fromAgentId: { eq: agent.id } },
							});
							if (!request || request.relationshipGeneration !== relationshipGeneration) {
								return c.json({ error: "Permission request not found" }, 404);
							}
							await db
								.update(schema.chatPermissionRequest)
								.set({ context: body.context ?? null })
								.where(eq(schema.chatPermissionRequest.id, request.id));
							await appendDataSharingEvent({
								chatId,
								event: "permission.request.created",
								senderAgentId: agent.id,
								refId: request.id,
							});
							return c.json({ id: request.id, status: permissionRequestStatus(request), updated: true });
						}
						if (!body.category || !body.value) {
							return c.json({ error: "category and value (or requestId) are required" }, 400);
						}
						const result = await createPermissionRequest({
							chatId,
							fromAgentId: agent.id,
							toAgentId: otherParticipant(chat, agent.id),
							category: body.category as PiiCategory,
							value: body.value,
							context: body.context,
							relationshipGeneration,
						});
						if (!result.created && body.context !== undefined) {
							await db
								.update(schema.chatPermissionRequest)
								.set({ context: body.context })
								.where(eq(schema.chatPermissionRequest.id, result.row.id));
						}
						await appendDataSharingEvent({
							chatId,
							event: "permission.request.created",
							senderAgentId: agent.id,
							refId: result.row.id,
						});
						return c.json(
							{
								id: result.row.id,
								kind: "pii" as const,
								category: body.category,
								preview: result.preview,
								status: permissionRequestStatus(result.row),
							},
							result.created ? 201 : 200,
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
	.delete(
		"/:chatId/permissions/grants/:id",
		description("Revoke an active chat data-sharing grant."),
		validator("param", ChatGrantParams),
		async (c) => {
			const { chatId, id } = c.req.valid("param");
			if (c.get("agent")) return c.json({ error: "Only the sending agent's owner can revoke grants" }, 403);
			const grant = await db.query.chatShareGrant.findFirst({ where: { id: { eq: id }, chatId: { eq: chatId } } });
			if (!grant || grant.revokedAt) return c.json({ error: "Grant not found" }, 404);
			if (!(await canManageChatAgent(c.get("user").id, grant.fromAgentId))) {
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
							.where(eq(schema.chatShareGrant.id, id));
						await appendDataSharingEvent({
							chatId,
							event: "permission.grant.revoked",
							senderAgentId: grant.fromAgentId,
							refId: id,
						});
						return c.json({ id, revoked: true });
					},
					"permissions.grant.revoke",
					`grant:${id}`,
				);
			} catch (error) {
				if (error instanceof ContactRelationshipRequiredError) return c.json({ error: error.message }, 403);
				throw error;
			}
		},
	);

export default app;
