import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	ContactRelationshipRequiredError,
	canManageChatAgent,
	getChatDetail,
	withChatMutationRelationship,
} from "@server/features/chat/access";
import type { PiiCategory } from "@server/features/contacts/contact-policy";
import { and, eq, isNull } from "drizzle-orm";
import { appendDataSharingEvent } from "./events";
import { hashPiiValue, maskPiiValue } from "./pii";

export { type PermissionRequestStatus, permissionRequestStatus } from "./request-state";

import { permissionRequestStatus } from "./request-state";

export const PERMISSION_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const permissionRequestRaceLost = Symbol("permissionRequestRaceLost");

export async function resetPermissionRequest(requestId: string, context?: string | null) {
	const expiresAt = new Date(Date.now() + PERMISSION_REQUEST_TTL_MS);
	const [row] = await db
		.update(schema.chatPermissionRequest)
		.set({ approvedAt: null, deniedAt: null, expiresAt, ...(context !== undefined ? { context } : {}) })
		.where(eq(schema.chatPermissionRequest.id, requestId))
		.returning();
	return row;
}

export async function createPermissionRequest(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	category: PiiCategory;
	value: string;
	context?: string | null;
	relationshipGeneration?: number | null;
}) {
	const valueHash = await hashPiiValue(input.category, input.value);
	const preview = maskPiiValue(input.category, input.value);
	const id = crypto.randomUUID();
	const [inserted] = await db
		.insert(schema.chatPermissionRequest)
		.values({
			id,
			chatId: input.chatId,
			fromAgentId: input.fromAgentId,
			toAgentId: input.toAgentId,
			category: input.category,
			valueHash,
			preview,
			context: input.context ?? null,
			relationshipGeneration: input.relationshipGeneration ?? null,
			expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
		})
		.onConflictDoNothing()
		.returning();

	const row =
		inserted ??
		(
			await db
				.select()
				.from(schema.chatPermissionRequest)
				.where(
					and(
						eq(schema.chatPermissionRequest.chatId, input.chatId),
						eq(schema.chatPermissionRequest.fromAgentId, input.fromAgentId),
						eq(schema.chatPermissionRequest.category, input.category),
						eq(schema.chatPermissionRequest.valueHash, valueHash),
						input.relationshipGeneration == null
							? isNull(schema.chatPermissionRequest.relationshipGeneration)
							: eq(schema.chatPermissionRequest.relationshipGeneration, input.relationshipGeneration),
					),
				)
				.limit(1)
		)[0];
	if (!row) throw new Error("Permission request conflict did not resolve to a row");
	return { row, valueHash, preview, created: !!inserted };
}

export type PermissionRequestDecision =
	| { ok: "approved"; grantId: string }
	| { ok: "denied" }
	| { fail: "not_found" | "forbidden" | "not_pending" | "chat_missing" }
	| { fail: "relationship_required"; message: string };

export async function decidePermissionRequest(input: {
	callerUserId: string;
	requestId: string;
	status: "approved" | "denied";
}): Promise<PermissionRequestDecision> {
	const [request] = await db
		.select()
		.from(schema.chatPermissionRequest)
		.where(eq(schema.chatPermissionRequest.id, input.requestId))
		.limit(1);
	if (!request) return { fail: "not_found" };
	if (!(await canManageChatAgent(input.callerUserId, request.fromAgentId))) return { fail: "forbidden" };
	if (permissionRequestStatus(request) !== "pending") return { fail: "not_pending" };
	const chat = await getChatDetail(request.chatId);
	if (!chat) return { fail: "chat_missing" };

	try {
		return await withChatMutationRelationship(
			chat,
			async () => {
				if (input.status === "denied") {
					const [transitioned] = await db
						.update(schema.chatPermissionRequest)
						.set({ deniedAt: new Date() })
						.where(
							and(
								eq(schema.chatPermissionRequest.id, request.id),
								isNull(schema.chatPermissionRequest.approvedAt),
								isNull(schema.chatPermissionRequest.deniedAt),
							),
						)
						.returning({ id: schema.chatPermissionRequest.id });
					if (!transitioned) return { fail: "not_pending" } as const;
					await appendDataSharingEvent({
						chatId: request.chatId,
						event: "permission.request.decided",
						senderAgentId: request.fromAgentId,
						refId: request.id,
					});
					return { ok: "denied" } as const;
				}

				let outcome: string;
				try {
					outcome = await db.transaction(async (tx) => {
						const [inserted] = await tx
							.insert(schema.chatShareGrant)
							.values({
								id: crypto.randomUUID(),
								chatId: request.chatId,
								fromAgentId: request.fromAgentId,
								toAgentId: request.toAgentId,
								category: request.category,
								valueHash: request.valueHash,
							})
							.onConflictDoNothing()
							.returning({ id: schema.chatShareGrant.id });
						const [existingGrant] = inserted
							? []
							: await tx
									.select({ id: schema.chatShareGrant.id })
									.from(schema.chatShareGrant)
									.where(
										and(
											eq(schema.chatShareGrant.chatId, request.chatId),
											eq(schema.chatShareGrant.fromAgentId, request.fromAgentId),
											eq(schema.chatShareGrant.category, request.category),
											eq(schema.chatShareGrant.valueHash, request.valueHash),
											isNull(schema.chatShareGrant.revokedAt),
										),
									)
									.limit(1);
						const active = inserted ?? existingGrant;
						if (!active) throw new Error("Approved grant could not be created");
						const [transitioned] = await tx
							.update(schema.chatPermissionRequest)
							.set({ approvedAt: new Date() })
							.where(
								and(
									eq(schema.chatPermissionRequest.id, request.id),
									isNull(schema.chatPermissionRequest.approvedAt),
									isNull(schema.chatPermissionRequest.deniedAt),
								),
							)
							.returning({ id: schema.chatPermissionRequest.id });
						if (!transitioned) throw permissionRequestRaceLost;
						return active.id;
					});
				} catch (error) {
					if (error === permissionRequestRaceLost) return { fail: "not_pending" } as const;
					throw error;
				}
				await appendDataSharingEvent({
					chatId: request.chatId,
					event: "permission.request.decided",
					senderAgentId: request.fromAgentId,
					refId: request.id,
				});
				return { ok: "approved", grantId: outcome } as const;
			},
			`permissions.request.${input.status}`,
			`request:${request.id}`,
		);
	} catch (error) {
		if (error instanceof ContactRelationshipRequiredError) {
			return { fail: "relationship_required", message: error.message };
		}
		throw error;
	}
}
