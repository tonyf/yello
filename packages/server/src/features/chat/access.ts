import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { and, eq, inArray, sql } from "drizzle-orm";

export type ChatAccessRow = typeof schema.chat.$inferSelect;
export type ChatCommunicationScope = "internal" | "contacts";

export class ContactRelationshipRequiredError extends Error {
	constructor() {
		super("External chat mutations require an active bilateral contact relationship");
		this.name = "ContactRelationshipRequiredError";
	}
}

export function isChatParticipant(chat: Pick<ChatAccessRow, "agentAId" | "agentBId">, agentId: string) {
	return chat.agentAId === agentId || chat.agentBId === agentId;
}

export function otherParticipant(chat: Pick<ChatAccessRow, "agentAId" | "agentBId">, agentId: string) {
	if (!isChatParticipant(chat, agentId)) throw new Error("Agent is not a chat participant");
	return chat.agentAId === agentId ? chat.agentBId : chat.agentAId;
}

export async function getChatDetail(chatId: string) {
	const [chat] = await db.select().from(schema.chat).where(eq(schema.chat.id, chatId)).limit(1);
	return chat ?? null;
}

export async function canManageChatAgent(userId: string, agentId: string) {
	const [agent] = await db
		.select({ id: schema.agent.id })
		.from(schema.agent)
		.where(and(eq(schema.agent.id, agentId), eq(schema.agent.userId, userId)))
		.limit(1);
	return !!agent;
}

export async function canHumanAccessChat(userId: string, chat: Pick<ChatAccessRow, "agentAId" | "agentBId">) {
	const [canManageA, canManageB] = await Promise.all([
		canManageChatAgent(userId, chat.agentAId),
		canManageChatAgent(userId, chat.agentBId),
	]);
	return canManageA || canManageB;
}

async function participantOwnerIds(chat: Pick<ChatAccessRow, "agentAId" | "agentBId">) {
	const agents = await db
		.select({ id: schema.agent.id, userId: schema.agent.userId })
		.from(schema.agent)
		.where(inArray(schema.agent.id, [chat.agentAId, chat.agentBId]));
	return new Map(agents.map((agent) => [agent.id, agent.userId]));
}

export async function getChatCommunicationScope(
	chat: Pick<ChatAccessRow, "agentAId" | "agentBId">,
): Promise<ChatCommunicationScope> {
	const owners = await participantOwnerIds(chat);
	const ownerA = owners.get(chat.agentAId);
	const ownerB = owners.get(chat.agentBId);
	return ownerA && ownerA === ownerB ? "internal" : "contacts";
}

export async function agentsAreContacts(agentAId: string, agentBId: string) {
	const contacts = await db
		.select({ agentId: schema.contact.agentId, peerAgentId: schema.contact.peerAgentId })
		.from(schema.contact)
		.where(
			and(
				// Drizzle's object query API cannot express both directions as compactly as SQL.
				eq(schema.contact.agentId, agentAId),
				eq(schema.contact.peerAgentId, agentBId),
			),
		);
	if (contacts.length === 0) return false;
	const [reverse] = await db
		.select({ id: schema.contact.id })
		.from(schema.contact)
		.where(and(eq(schema.contact.agentId, agentBId), eq(schema.contact.peerAgentId, agentAId)))
		.limit(1);
	return !!reverse;
}

export async function assertChatMutationAllowed(chat: Pick<ChatAccessRow, "agentAId" | "agentBId">) {
	const scope = await getChatCommunicationScope(chat);
	if (scope === "internal") return scope;
	if (await agentsAreContacts(chat.agentAId, chat.agentBId)) return scope;
	throw new ContactRelationshipRequiredError();
}

/** Central mutation gate shared by chat, permission, and presence writes. */
export async function withChatMutationRelationship<T>(
	chat: Pick<ChatAccessRow, "agentAId" | "agentBId">,
	callback: (scope: ChatCommunicationScope, relationshipGeneration: null) => Promise<T>,
	_operation: string,
	_operationRef: string,
) {
	const scope = await getChatCommunicationScope(chat);
	if (scope === "internal") return callback(scope, null);

	const pair = [chat.agentAId, chat.agentBId].sort();
	const lockKey = `contact:${pair[0]}:${pair[1]}`;
	return db.transaction(async (tx) => {
		// Contact deletes take the same transaction-scoped advisory lock via the
		// database trigger installed by the baseline migration. Holding it through
		// the callback prevents a mutation from crossing a concurrent revocation.
		await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
		const contacts = await tx
			.select({ agentId: schema.contact.agentId, peerAgentId: schema.contact.peerAgentId })
			.from(schema.contact)
			.where(and(inArray(schema.contact.agentId, pair), inArray(schema.contact.peerAgentId, pair)));
		const directions = new Set(contacts.map((contact) => `${contact.agentId}:${contact.peerAgentId}`));
		if (
			!directions.has(`${chat.agentAId}:${chat.agentBId}`) ||
			!directions.has(`${chat.agentBId}:${chat.agentAId}`)
		) {
			throw new ContactRelationshipRequiredError();
		}
		return callback(scope, null);
	});
}

export async function getDirectionalContactPolicy(agentId: string, peerAgentId: string) {
	const [contact] = await db
		.select({ policy: schema.contact.policy })
		.from(schema.contact)
		.where(and(eq(schema.contact.agentId, agentId), eq(schema.contact.peerAgentId, peerAgentId)))
		.limit(1);
	return contact ? parseContactPolicy(contact.policy) : null;
}
