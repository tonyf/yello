import { sValidator } from "@hono/standard-validator";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";
import {
	getChatPolicy,
	hashShareValueForCategory,
	PERMISSION_REQUEST_TTL_MS,
	resolveCategoryModes,
	serializeChatPolicy,
} from "@/lib/chat-permissions";
import { maskPiiValue } from "@/lib/chat-sanitization";
import {
	getAgentChatCommunicationScope,
	getAgentOrganizationId,
	getChatDetail,
	getDirectionalContactPolicy,
	isChatParticipant,
} from "@/lib/chats";
import type { PiiCategory } from "@/lib/contact-policy";
import { appendChatControlEvent, type ChatControlEvent } from "@/lib/s2-chat";
import { decryptSecret } from "@/lib/secret-encryption";
import { validationHook } from "@/lib/validators";
import {
	ChatGrantParams,
	ChatPermissionsParams,
	CreatePermissionRequestBody,
	ListChatPermissionsQuery,
	SetChatPolicyBody,
} from "@/schemas/permissions";

type Chat = NonNullable<Awaited<ReturnType<typeof getChatDetail>>>;

function otherParticipant(chat: Chat, userId: string) {
	return chat.userAId === userId ? chat.userBId : chat.userAId;
}

/** Sender org owns the sender→recipient edge; default to the chat org for same-org agents. */
async function senderOrganizationId(chat: Chat, senderUserId: string) {
	return (await getAgentOrganizationId(senderUserId)) ?? chat.organizationId;
}

/**
 * Fire-and-forget chat.control emit for routes that only hold the request/grant row. The stream is
 * named by the CHAT's organization — not the sender org stored on permission rows — so the chat is
 * looked up first. Advisory only: failures are swallowed (clients fall back to their safety-net poll).
 */
function emitChatControlEvent(chatId: string, event: ChatControlEvent, senderUserId: string, refId: string | null) {
	void (async () => {
		const chat = await getChatDetail(chatId);
		if (!chat) return;
		await appendChatControlEvent({ organizationId: chat.organizationId, chatId, event, senderUserId, refId });
	})().catch((error) => {
		console.error("[chat-control] Failed to emit chat control event", {
			chatId,
			event,
			error: error instanceof Error ? error.message : String(error),
		});
	});
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/** GET /chats/:chatId/permissions — the caller's own outbound modes, grants, and pending requests. */
	.get(
		"/chats/:chatId/permissions",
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
			const senderOrg = await senderOrganizationId(chat, senderUserId);

			// The sender agent reads its own state (polling); otherwise only the sender's org admins.
			if (caller.id === senderUserId) {
				if (
					!agentSessionHasCapability(c.get("agentSession"), "data:request", {
						organizationId: senderOrg,
						scope: "organization",
					})
				) {
					return c.json({ error: "Agent runtime requires data:request" }, 403);
				}
			} else if (!(await requireOrgAdmin(caller.id, senderOrg))) {
				return c.json({ error: "You do not have permission to view these chat permissions" }, 403);
			}

			const recipientUserId = otherParticipant(chat, senderUserId);
			const [chatPolicy, contactPolicy] = await Promise.all([
				getChatPolicy(chatId, senderUserId),
				getDirectionalContactPolicy(senderOrg, senderUserId, recipientUserId),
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
	.get("/chats/:chatId/permissions/reveals", sValidator("param", ChatPermissionsParams, validationHook), async (c) => {
		const { chatId } = c.req.valid("param");
		const caller = c.get("user");
		const chat = await getChatDetail(chatId);
		if (!chat) return c.json({ error: "Chat not found" }, 404);

		if (isChatParticipant(chat, caller.id)) {
			const communicationScope = await getAgentChatCommunicationScope(c.get("agentSession"), chat);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "chats:read", {
					organizationId: chat.organizationId,
					scope: "organization",
					communicationScope,
				})
			) {
				return c.json({ error: "Agent runtime requires chats:read" }, 403);
			}
		} else {
			const [orgA, orgB] = await Promise.all([
				senderOrganizationId(chat, chat.userAId),
				senderOrganizationId(chat, chat.userBId),
			]);
			const [adminA, adminB] = await Promise.all([
				requireOrgAdmin(caller.id, orgA),
				requireOrgAdmin(caller.id, orgB),
			]);
			if (!adminA && !adminB) {
				return c.json({ error: "You do not have permission to reveal chat permissions" }, 403);
			}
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
	})

	/** PUT /chats/:chatId/policy — the sender's owner sets per-category modes for their outbound side. */
	.put(
		"/chats/:chatId/policy",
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
			const senderOrg = await senderOrganizationId(chat, senderUserId);

			if (
				!agentSessionHasCapability(c.get("agentSession"), "data:approve", {
					organizationId: senderOrg,
					scope: "organization",
				})
			) {
				return c.json({ error: "Agent runtime requires data:approve" }, 403);
			}
			if (!(await requireOrgAdmin(caller.id, senderOrg))) {
				return c.json({ error: "Only the sending agent's owner can edit chat permissions" }, 403);
			}

			const serialized = serializeChatPolicy({ pii: body.pii ?? {}, topics: body.topics });
			const now = new Date();
			await db
				.insert(schema.chatPolicy)
				.values({
					id: crypto.randomUUID(),
					organizationId: senderOrg,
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

			void appendChatControlEvent({
				organizationId: chat.organizationId,
				chatId,
				event: "policy.updated",
				senderUserId,
				refId: null,
			});

			const contactPolicy = await getDirectionalContactPolicy(
				senderOrg,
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
	)

	/** POST /chats/:chatId/permissions/requests — agent requests permission for a value, with context. */
	.post(
		"/chats/:chatId/permissions/requests",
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
			const senderOrg = await senderOrganizationId(chat, caller.id);
			if (
				!agentSessionHasCapability(c.get("agentSession"), "data:request", {
					organizationId: senderOrg,
					scope: "organization",
				})
			) {
				return c.json({ error: "Agent runtime requires data:request" }, 403);
			}

			// Update an existing request's context (e.g. one auto-created by a blocked send).
			// Adding context never changes the decision, so the existing status is the resulting status.
			if (body.requestId) {
				const [existing] = await db
					.select({
						id: schema.chatPermissionRequest.id,
						chatId: schema.chatPermissionRequest.chatId,
						agentUserId: schema.chatPermissionRequest.agentUserId,
						status: schema.chatPermissionRequest.status,
					})
					.from(schema.chatPermissionRequest)
					.where(eq(schema.chatPermissionRequest.id, body.requestId))
					.limit(1);
				if (!existing || existing.agentUserId !== caller.id || existing.chatId !== chatId) {
					return c.json({ error: "Permission request not found" }, 404);
				}
				await db
					.update(schema.chatPermissionRequest)
					.set({ context: body.context ?? null, requestedByUserId: caller.id })
					.where(eq(schema.chatPermissionRequest.id, body.requestId));
				void appendChatControlEvent({
					organizationId: chat.organizationId,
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
					organizationId: senderOrg,
					chatId,
					agentUserId: caller.id,
					contactUserId: recipientUserId,
					kind: "pii",
					category,
					valueHash,
					preview,
					context: body.context ?? null,
					status: "pending",
					requestedByUserId: caller.id,
					expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
				})
				.onConflictDoUpdate({
					target: [
						schema.chatPermissionRequest.chatId,
						schema.chatPermissionRequest.agentUserId,
						schema.chatPermissionRequest.category,
						schema.chatPermissionRequest.valueHash,
					],
					// Refresh the agent-supplied context/preview only; never silently reopen a denied request.
					set: { context: body.context ?? null, preview, requestedByUserId: caller.id },
				})
				.returning({ id: schema.chatPermissionRequest.id, status: schema.chatPermissionRequest.status });

			void appendChatControlEvent({
				organizationId: chat.organizationId,
				chatId,
				event: "permission.request.created",
				senderUserId: caller.id,
				refId: row?.id ?? id,
			});
			return c.json({ id: row?.id ?? id, kind: "pii", category, preview, status: row?.status ?? "pending" }, 201);
		},
	)

	/** POST /permissions/requests/:id/approve — sender's owner approves → creates the per-value grant. */
	.post("/permissions/requests/:id/approve", async (c) => {
		const requestId = c.req.param("id");
		const caller = c.get("user");
		const [request] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId))
			.limit(1);
		if (!request) return c.json({ error: "Permission request not found" }, 404);

		if (
			!agentSessionHasCapability(c.get("agentSession"), "data:approve", {
				organizationId: request.organizationId,
				scope: "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires data:approve" }, 403);
		}
		if (!(await requireOrgAdmin(caller.id, request.organizationId))) {
			return c.json({ error: "Only the sending agent's owner can approve sharing requests" }, 403);
		}
		if (request.status !== "pending") {
			return c.json({ error: "Permission request is not pending" }, 400);
		}

		const now = new Date();
		const grantId = crypto.randomUUID();
		// Revoked grants are tombstones so historical tokens stay dark; re-approval creates a new id.
		const [insertedGrant] = await db
			.insert(schema.chatShareGrant)
			.values({
				id: grantId,
				organizationId: request.organizationId,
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
		let effectiveGrantId = insertedGrant?.id;
		if (!effectiveGrantId) {
			const [activeGrant] = await db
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
			effectiveGrantId = activeGrant?.id;
		}
		if (!effectiveGrantId) return c.json({ error: "Approved grant could not be created" }, 500);

		await db
			.update(schema.chatPermissionRequest)
			.set({ status: "approved", decidedByUserId: caller.id, decidedAt: now })
			.where(eq(schema.chatPermissionRequest.id, requestId));

		emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
		return c.json({ approved: true, grantId: effectiveGrantId });
	})

	/** POST /permissions/requests/:id/deny — sender's owner denies → request denied, send fails. */
	.post("/permissions/requests/:id/deny", async (c) => {
		const requestId = c.req.param("id");
		const caller = c.get("user");
		const [request] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId))
			.limit(1);
		if (!request) return c.json({ error: "Permission request not found" }, 404);

		if (
			!agentSessionHasCapability(c.get("agentSession"), "data:approve", {
				organizationId: request.organizationId,
				scope: "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires data:approve" }, 403);
		}
		if (!(await requireOrgAdmin(caller.id, request.organizationId))) {
			return c.json({ error: "Only the sending agent's owner can deny sharing requests" }, 403);
		}
		if (request.status !== "pending") {
			return c.json({ error: "Permission request is not pending" }, 400);
		}

		const now = new Date();
		await db
			.update(schema.chatPermissionRequest)
			.set({ status: "denied", decidedByUserId: caller.id, decidedAt: now })
			.where(eq(schema.chatPermissionRequest.id, requestId));

		emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
		return c.json({ denied: true });
	})

	/** DELETE /chats/:chatId/permissions/grants/:id — revoke a grant (the only way a grant ends). */
	.delete("/chats/:chatId/permissions/grants/:id", sValidator("param", ChatGrantParams, validationHook), async (c) => {
		const { chatId, id: grantId } = c.req.valid("param");
		const caller = c.get("user");
		const [grant] = await db
			.select()
			.from(schema.chatShareGrant)
			.where(and(eq(schema.chatShareGrant.id, grantId), eq(schema.chatShareGrant.chatId, chatId)))
			.limit(1);
		if (!grant || grant.revokedAt) return c.json({ error: "Grant not found" }, 404);

		if (
			!agentSessionHasCapability(c.get("agentSession"), "data:approve", {
				organizationId: grant.organizationId,
				scope: "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires data:approve" }, 403);
		}
		if (!(await requireOrgAdmin(caller.id, grant.organizationId))) {
			return c.json({ error: "Only the sending agent's owner can revoke grants" }, 403);
		}

		await db
			.update(schema.chatShareGrant)
			.set({ encryptedValue: null, revokedAt: new Date() })
			.where(eq(schema.chatShareGrant.id, grantId));

		emitChatControlEvent(chatId, "permission.grant.revoked", grant.agentUserId, grantId);
		return c.json({ id: grantId, revoked: true });
	});

export default app;
