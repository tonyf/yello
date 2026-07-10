import { and, eq, inArray } from "drizzle-orm";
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

/** Delete every agent resource before its owning user or organization disappears. */
export async function deleteOwnedAgents(owner: AgentOwnerRef): Promise<number> {
	const agentUserIds = await listOwnedAgentUserIds(owner);
	if (agentUserIds.length === 0) return 0;

	// Remove externally indexed documents before the database mutation. A search
	// failure aborts the owner deletion instead of leaving discoverable orphans.
	for (const agentUserId of agentUserIds) {
		assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(agentUserId));
	}

	await db.transaction(async (tx) => {
		await tx.delete(schema.user).where(inArray(schema.user.id, agentUserIds));
	});

	const customerId = owner.type === "user" ? owner.userId : owner.organizationId;
	await trackAgentDelta(customerId, -agentUserIds.length);
	return agentUserIds.length;
}

/** Re-evaluate every personal agent after its owner's ban state changes. */
export async function syncOwnedAgentSearchDocuments(owner: AgentOwnerRef): Promise<void> {
	for (const agentUserId of await listOwnedAgentUserIds(owner)) {
		assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId));
	}
}
