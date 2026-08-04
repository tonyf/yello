import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	type ContactPolicy,
	DEFAULT_PII_MODES,
	getContactPiiCategoryMode,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
	type PiiCategoryModes,
	type PiiMode,
	piiModesForCategory,
} from "@server/features/contacts/contact-policy";
import { and, eq } from "drizzle-orm";

export const CHAT_POLICY_VERSION = 1;

export type ChatPolicy = {
	version: typeof CHAT_POLICY_VERSION;
	pii: PiiCategoryModes;
	/** Reserved wire-compatible metadata. Topic text is not enforced. */
	topics?: string[];
};

const modes = new Set<string>(PII_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeChatPolicy(value: unknown): ChatPolicy | null {
	if (!isRecord(value)) return null;
	const input = isRecord(value.pii) ? value.pii : {};
	const pii: PiiCategoryModes = {};
	for (const category of PII_CATEGORIES) {
		const mode = input[category];
		if (typeof mode !== "string" || !modes.has(mode)) continue;
		const parsed = mode as PiiMode;
		pii[category] = piiModesForCategory(category).includes(parsed) ? parsed : DEFAULT_PII_MODES[category];
	}
	const topics = Array.isArray(value.topics)
		? value.topics.filter((topic): topic is string => typeof topic === "string")
		: undefined;
	if (Object.keys(pii).length === 0 && !topics?.length) return null;
	return { version: CHAT_POLICY_VERSION, pii, ...(topics?.length ? { topics } : {}) };
}

export function parseChatPolicy(value: string | null | undefined) {
	if (!value) return null;
	try {
		return normalizeChatPolicy(JSON.parse(value));
	} catch {
		return null;
	}
}

export function serializeChatPolicy(value: unknown) {
	return JSON.stringify(normalizeChatPolicy(value) ?? { version: CHAT_POLICY_VERSION, pii: {} });
}

export function resolveCategoryMode(
	category: PiiCategory,
	chatPolicy: ChatPolicy | null,
	contactPolicy: ContactPolicy | null,
): PiiMode {
	return (
		chatPolicy?.pii[category] ??
		(contactPolicy ? getContactPiiCategoryMode(contactPolicy, category) : null) ??
		DEFAULT_PII_MODES[category]
	);
}

export function resolveCategoryModes(chatPolicy: ChatPolicy | null, contactPolicy: ContactPolicy | null) {
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [category, resolveCategoryMode(category, chatPolicy, contactPolicy)]),
	) as Record<PiiCategory, PiiMode>;
}

export async function getChatPolicy(chatId: string, senderAgentId: string) {
	const [row] = await db
		.select({ policy: schema.chatPolicy.policy })
		.from(schema.chatPolicy)
		.where(and(eq(schema.chatPolicy.chatId, chatId), eq(schema.chatPolicy.senderAgentId, senderAgentId)))
		.limit(1);
	return row ? parseChatPolicy(row.policy) : null;
}

export async function setChatPolicy(chatId: string, senderAgentId: string, value: unknown) {
	const policy = serializeChatPolicy(value);
	const now = new Date();
	await db
		.insert(schema.chatPolicy)
		.values({ id: crypto.randomUUID(), chatId, senderAgentId, policy, createdAt: now, updatedAt: now })
		.onConflictDoUpdate({
			target: [schema.chatPolicy.chatId, schema.chatPolicy.senderAgentId],
			set: { policy, updatedAt: now },
		});
	return parseChatPolicy(policy);
}
