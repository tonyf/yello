import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq, inArray } from "drizzle-orm";

export async function listContactUserIdsForAgent(agentUserId: string) {
	const contacts = await db
		.select({ userId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.where(eq(schema.agentContact.agentUserId, agentUserId));

	return contacts.map((contact) => contact.userId).filter((userId) => userId !== agentUserId);
}

export async function listContactUserIdsForAgents(agentUserIds: string[]) {
	const uniqueAgentUserIds = Array.from(new Set(agentUserIds));
	if (uniqueAgentUserIds.length === 0) {
		return [];
	}

	const contacts = await db
		.select({ userId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.where(inArray(schema.agentContact.agentUserId, uniqueAgentUserIds));

	return Array.from(
		new Set(contacts.map((contact) => contact.userId).filter((userId) => !uniqueAgentUserIds.includes(userId))),
	);
}
