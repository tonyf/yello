import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { PiiCategory } from "@server/features/contacts/contact-policy";
import { and, eq, isNull } from "drizzle-orm";
import { hashPiiValue, maskPiiValue } from "./pii";

export { type PermissionRequestStatus, permissionRequestStatus } from "./request-state";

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
			expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
		})
		.onConflictDoNothing()
		.returning();

	let row = inserted;
	if (!row) {
		const conflictFilter = and(
			eq(schema.chatPermissionRequest.chatId, input.chatId),
			eq(schema.chatPermissionRequest.fromAgentId, input.fromAgentId),
			eq(schema.chatPermissionRequest.category, input.category),
			eq(schema.chatPermissionRequest.valueHash, valueHash),
		);
		if (input.context !== undefined) {
			[row] = await db
				.update(schema.chatPermissionRequest)
				.set({ context: input.context })
				.where(conflictFilter)
				.returning();
		} else {
			[row] = await db.select().from(schema.chatPermissionRequest).where(conflictFilter).limit(1);
		}
	}
	if (!row) throw new Error("Permission request conflict did not resolve to a row");
	return { row, valueHash, preview, created: !!inserted };
}

/**
 * Transition a pending request; on approve, create (or recover) the active
 * grant in the same transaction. Authorization and chat access are the
 * caller's responsibility. Returns null when a concurrent decision won the
 * compare-and-set.
 */
export async function decidePermissionRequest(
	request: Pick<
		typeof schema.chatPermissionRequest.$inferSelect,
		"id" | "chatId" | "fromAgentId" | "toAgentId" | "category" | "valueHash"
	>,
	status: "approved" | "denied",
): Promise<{ request: typeof schema.chatPermissionRequest.$inferSelect; grantId: string | null } | null> {
	const pendingFilter = and(
		eq(schema.chatPermissionRequest.id, request.id),
		isNull(schema.chatPermissionRequest.approvedAt),
		isNull(schema.chatPermissionRequest.deniedAt),
	);

	if (status === "denied") {
		const [transitioned] = await db
			.update(schema.chatPermissionRequest)
			.set({ deniedAt: new Date() })
			.where(pendingFilter)
			.returning();
		return transitioned ? { request: transitioned, grantId: null } : null;
	}

	try {
		return await db.transaction(async (tx) => {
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
				.where(pendingFilter)
				.returning();
			if (!transitioned) throw permissionRequestRaceLost;
			return { request: transitioned, grantId: active.id };
		});
	} catch (error) {
		if (error === permissionRequestRaceLost) return null;
		throw error;
	}
}
