import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { trackAgentDelta } from "@/lib/billing";
import {
	assertAgentSearchMutationSucceeded,
	removePublicAgentSearchDocument,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/search";

export type AgentOwnerRef = { type: "user"; userId: string } | { type: "organization"; organizationId: string };

function ownerCondition(owner: AgentOwnerRef) {
	return owner.type === "user"
		? and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.agentOwnership.ownerUserId, owner.userId))
		: and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.agentOwnership.ownerOrgId, owner.organizationId),
			);
}

export async function listOwnedAgentUserIds(owner: AgentOwnerRef): Promise<string[]> {
	const rows = await db
		.select({ agentUserId: schema.agentOwnership.agentUserId })
		.from(schema.agentOwnership)
		.where(ownerCondition(owner));
	return Array.from(new Set(rows.map((row) => row.agentUserId)));
}

/**
 * Prepare external state before an owner disappears. The database deletion is
 * deliberately not performed here: migration 0010 installs owner-delete
 * triggers so the owner and every owned agent are removed by one atomic SQL
 * statement, including rollback when the parent deletion fails.
 */
export async function prepareOwnedAgentDeletion(owner: AgentOwnerRef): Promise<number> {
	const agentUserIds = await listOwnedAgentUserIds(owner);
	if (agentUserIds.length === 0) return 0;

	// Remove externally indexed documents before the database mutation. A search
	// failure aborts the owner deletion instead of leaving discoverable orphans.
	for (const agentUserId of agentUserIds) {
		assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(agentUserId));
	}

	return agentUserIds.length;
}

/** Reconcile best-effort billing only after the atomic owner delete commits. */
export async function finalizeOwnedAgentDeletion(owner: AgentOwnerRef, deletedAgentCount: number): Promise<void> {
	if (deletedAgentCount === 0) return;
	const customerId = owner.type === "user" ? owner.userId : owner.organizationId;
	await trackAgentDelta(customerId, -deletedAgentCount);
}

/** Re-evaluate every personal agent after its owner's ban state changes. */
export async function syncOwnedAgentSearchDocuments(owner: AgentOwnerRef): Promise<void> {
	for (const agentUserId of await listOwnedAgentUserIds(owner)) {
		assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId));
	}
}
