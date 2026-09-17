import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import { chatOutboundRuleSet } from "@server/db/schema";
import { publishDataSharingInvalidation } from "@server/features/data-sharing/events";
import { OutboundRules, type OutboundRule } from "@server/protocol/outbound-rules";
import { and, eq } from "drizzle-orm";
import { createRuleHistory } from "./history";

export class RuleRevisionConflict extends Error {
	constructor() {
		super("Outbound rules changed. Reload the saved rules before saving or testing this draft.");
	}
}

export async function loadRuleSet(chatId: string, senderAgentId: string) {
	const row = await db.query.chatOutboundRuleSet.findFirst({
		where: { chatId: { eq: chatId }, senderAgentId: { eq: senderAgentId } },
	});

	return row ? { ...row, rules: OutboundRules.parse(row.rules) } : null;
}

export type StoredRuleSet = NonNullable<Awaited<ReturnType<typeof loadRuleSet>>>;

export async function saveRuleSet(
	chatId: string,
	senderAgentId: string,
	ownerId: string,
	expectedRevision: number,
	rules: OutboundRule[],
) {
	const row = await db.transaction(async (tx) => {
		const values = {
			revision: expectedRevision + 1,
			rules: toJsonb(rules),
			updatedByUserId: ownerId,
			updatedAt: new Date(),
		};

		const [saved] =
			expectedRevision === 0
				? await tx
						.insert(chatOutboundRuleSet)
						.values({ chatId, senderAgentId, ...values })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(chatOutboundRuleSet)
						.set(values)
						.where(
							and(
								eq(chatOutboundRuleSet.chatId, chatId),
								eq(chatOutboundRuleSet.senderAgentId, senderAgentId),
								eq(chatOutboundRuleSet.revision, expectedRevision),
							),
						)
						.returning();

		if (!saved) throw new RuleRevisionConflict();

		// Initial saves provision history once. Cleanup remains available during an S2 outage.
		if (expectedRevision === 0) await createRuleHistory(chatId, senderAgentId);

		return saved;
	});

	publishDataSharingInvalidation({ chatId, senderAgentId, kind: "outbound_rules" });

	return row;
}
