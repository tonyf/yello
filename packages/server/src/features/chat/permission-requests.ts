import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { canManageAgent } from "@server/features/agents/agent-ownership";
import {
	ContactRelationshipRequiredError,
	emitChatControlEvent,
	getChatDetail,
	withChatMutationRelationship,
} from "@server/features/chat/chats";
import { and, eq, isNull } from "drizzle-orm";

const permissionRequestRaceLost = Symbol("permissionRequestRaceLost");

export type PermissionRequestDecision =
	| { ok: "approved"; grantId: string }
	| { ok: "denied" }
	| { fail: "not_found" }
	| { fail: "forbidden" }
	| { fail: "not_pending" }
	| { fail: "chat_missing" }
	| { fail: "relationship_required"; message: string };

/**
 * Approve or deny a pending chat permission request on behalf of the sending
 * agent's owner. Approval creates (or recovers) the per-value share grant and
 * transitions the request in one transaction; losing the status CAS to a
 * concurrent decision reports not_pending rather than duplicating grants.
 */
export async function decidePermissionRequest(input: {
	callerId: string;
	/** Agent runtimes may never decide sharing requests, even for agents they can manage. */
	callerIsAgentRuntime: boolean;
	requestId: string;
	status: "approved" | "denied";
}): Promise<PermissionRequestDecision> {
	const { callerId, requestId, status } = input;
	const [request] = await db
		.select()
		.from(schema.chatPermissionRequest)
		.where(eq(schema.chatPermissionRequest.id, requestId))
		.limit(1);
	if (!request) return { fail: "not_found" };
	if (input.callerIsAgentRuntime || !(await canManageAgent(callerId, request.agentUserId))) {
		return { fail: "forbidden" };
	}
	if (request.status !== "pending") return { fail: "not_pending" };
	const chat = await getChatDetail(request.chatId);
	if (!chat) return { fail: "chat_missing" };

	try {
		return await withChatMutationRelationship(
			chat,
			async (_scope, relationshipGeneration): Promise<PermissionRequestDecision> => {
				if (request.relationshipGeneration !== relationshipGeneration) {
					return { fail: "not_pending" };
				}
				if (status === "denied") {
					const transitioned = await db.transaction(async (tx) => {
						const [row] = await tx
							.update(schema.chatPermissionRequest)
							.set({ status: "denied", decidedByUserId: callerId, decidedAt: new Date() })
							.where(
								and(
									eq(schema.chatPermissionRequest.id, requestId),
									eq(schema.chatPermissionRequest.status, "pending"),
								),
							)
							.returning({ id: schema.chatPermissionRequest.id });
						return row;
					});
					if (!transitioned) return { fail: "not_pending" };
					await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
					return { ok: "denied" };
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
								grantedByUserId: callerId,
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
							.set({ status: "approved", decidedByUserId: callerId, decidedAt: now })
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
					if (error === permissionRequestRaceLost) return { fail: "not_pending" };
					throw error;
				}
				await emitChatControlEvent(request.chatId, "permission.request.decided", request.agentUserId, requestId);
				return { ok: "approved", grantId: effectiveGrantId };
			},
			status === "approved" ? "permissions.request.approve" : "permissions.request.deny",
			`request:${requestId}`,
		);
	} catch (error) {
		if (error instanceof ContactRelationshipRequiredError) {
			return { fail: "relationship_required", message: error.message };
		}
		throw error;
	}
}
