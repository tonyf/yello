import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { and, eq } from "drizzle-orm";

export async function getDirectionalContactPolicy(agentId: string, peerAgentId: string) {
	const [contact] = await db
		.select({ policy: schema.contact.policy })
		.from(schema.contact)
		.where(and(eq(schema.contact.agentId, agentId), eq(schema.contact.peerAgentId, peerAgentId)))
		.limit(1);
	return contact ? parseContactPolicy(contact.policy) : null;
}
