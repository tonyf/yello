import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import type { PiiCategory } from "@yellobook/privacy/policy";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { publishDataSharingInvalidation } from "./events";
import { hashPiiValue, maskPiiValue } from "./pii";

const PERMISSION_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const permissionRequestSelection = {
	id: schema.chatPermissionRequest.id,
	chatId: schema.chatPermissionRequest.chatId,
	fromAgentId: schema.chatPermissionRequest.fromAgentId,
	toAgentId: schema.chatPermissionRequest.toAgentId,

	category: schema.chatPermissionRequest.category,
	preview: schema.chatPermissionRequest.preview,
	context: schema.chatPermissionRequest.context,

	status: sql<"pending" | "approved" | "denied" | "expired">`
		CASE
			WHEN ${schema.chatPermissionRequest.status} = 'pending'
				AND ${schema.chatPermissionRequest.expiresAt} IS NOT NULL
				AND ${schema.chatPermissionRequest.expiresAt} <= now()
				THEN 'expired'
			ELSE ${schema.chatPermissionRequest.status}
		END
	`.as("status"),

	createdAt: schema.chatPermissionRequest.createdAt,

	decidedAt: sql<Date | null>`
		COALESCE(
			${schema.chatPermissionRequest.approvedAt},
			${schema.chatPermissionRequest.deniedAt}
		)
	`.as("decided_at"),

	expiresAt: schema.chatPermissionRequest.expiresAt,
};

export async function resetPermissionRequest(requestId: string, context?: string | null, tx?: DbTransaction) {
	const expiresAt = new Date(Date.now() + PERMISSION_REQUEST_TTL_MS);

	const update: Partial<typeof schema.chatPermissionRequest.$inferInsert> = {
		approvedAt: null,
		deniedAt: null,
		expiresAt,
	};

	if (context !== undefined) update.context = context;

	const [row] = await (tx ?? db)
		.update(schema.chatPermissionRequest)
		.set(update)
		.where(eq(schema.chatPermissionRequest.id, requestId))
		.returning();

	if (!row) throw new Error("Permission request disappeared before it could be reset");

	// Transaction callers publish only after their transaction commits.
	if (!tx) publishDataSharingInvalidation({ chatId: row.chatId, senderAgentId: row.fromAgentId, kind: "requests" });

	return row;
}

export async function createPermissionRequest(
	input: {
		chatId: string;
		fromAgentId: string;
		toAgentId: string;
		category: PiiCategory;
		value: string;
		context?: string | null;
	},
	tx?: DbTransaction,
) {
	const database = tx ?? db;
	const valueHash = await hashPiiValue(input.category, input.value);
	const preview = maskPiiValue(input.category, input.value);

	const [inserted] = await database
		.insert(schema.chatPermissionRequest)
		.values({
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
		.returning({
			id: schema.chatPermissionRequest.id,
		});

	let id = inserted?.id;

	if (!id) {
		const where = and(
			eq(schema.chatPermissionRequest.chatId, input.chatId),
			eq(schema.chatPermissionRequest.fromAgentId, input.fromAgentId),
			eq(schema.chatPermissionRequest.category, input.category),
			eq(schema.chatPermissionRequest.valueHash, valueHash),
		);

		const [existing] =
			input.context !== undefined
				? await database
						.update(schema.chatPermissionRequest)
						.set({
							context: input.context,
						})
						.where(where)
						.returning({
							id: schema.chatPermissionRequest.id,
						})
				: await database
						.select({
							id: schema.chatPermissionRequest.id,
						})
						.from(schema.chatPermissionRequest)
						.where(where)
						.limit(1);

		id = existing?.id;
	}

	if (!id) {
		throw new Error("Permission request conflict did not resolve to a row");
	}

	const [row] = await database
		.select(permissionRequestSelection)
		.from(schema.chatPermissionRequest)
		.where(eq(schema.chatPermissionRequest.id, id))
		.limit(1);

	if (!row) {
		throw new Error("Permission request disappeared");
	}

	// Also covers requests created by outbound PII enforcement, before it returns permission_required.
	if (!tx)
		publishDataSharingInvalidation({ chatId: input.chatId, senderAgentId: input.fromAgentId, kind: "requests" });

	return {
		row,
		created: inserted !== undefined,
	};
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
) {
	const pending = and(
		eq(schema.chatPermissionRequest.id, request.id),
		eq(schema.chatPermissionRequest.status, "pending"),
		or(isNull(schema.chatPermissionRequest.expiresAt), gt(schema.chatPermissionRequest.expiresAt, sql`now()`)),
	);

	if (status === "denied") {
		const [updated] = await db
			.update(schema.chatPermissionRequest)
			.set({ deniedAt: new Date() })
			.where(pending)
			.returning();

		return updated
			? {
					request: updated,
					grantId: null,
				}
			: null;
	}

	return db.transaction(async (tx) => {
		/*
		 * Claim the request first.
		 *
		 * This CAS ensures only one concurrent approval/denial can win.
		 */
		const [updated] = await tx
			.update(schema.chatPermissionRequest)
			.set({ approvedAt: new Date() })
			.where(pending)
			.returning();

		if (!updated) {
			return null;
		}

		const [createdGrant] = await tx
			.insert(schema.chatShareGrant)
			.values({
				chatId: request.chatId,
				fromAgentId: request.fromAgentId,
				toAgentId: request.toAgentId,
				category: request.category,
				valueHash: request.valueHash,
			})
			.onConflictDoNothing()
			.returning({
				id: schema.chatShareGrant.id,
			});

		if (createdGrant) {
			return {
				request: updated,
				grantId: createdGrant.id,
			};
		}

		const existingGrant = await tx.query.chatShareGrant.findFirst({
			where: {
				chatId: { eq: request.chatId },
				fromAgentId: { eq: request.fromAgentId },
				category: { eq: request.category },
				valueHash: { eq: request.valueHash },
				revokedAt: { isNull: true },
			},
			columns: {
				id: true,
			},
		});

		if (!existingGrant) {
			throw new Error("Approved grant could not be created");
		}

		return {
			request: updated,
			grantId: existingGrant.id,
		};
	});
}
