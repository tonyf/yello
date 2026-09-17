import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import { chatOutboundEvaluation, chatOutboundRuleRevision, chatOutboundRuleSet } from "@server/db/schema";
import { publishDataSharingInvalidation } from "@server/features/data-sharing/events";
import { OutboundRules, type OutboundRule } from "@server/protocol/outbound-rules";
import { and, desc, eq, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";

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
		await tx
			.insert(chatOutboundRuleRevision)
			.values({ ruleSetId: saved.id, revision: saved.revision, rules: toJsonb(rules), updatedByUserId: ownerId });

		return saved;
	});

	publishDataSharingInvalidation({ chatId, senderAgentId, kind: "outbound_rules" });

	return row;
}

const RejectionCursor = z.object({ timestamp: z.iso.datetime(), id: z.uuid() });

export function parseRejectionCursor(cursor: string) {
	return RejectionCursor.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
}

export async function listRuleRejections(ruleSetId: string, cursor?: z.infer<typeof RejectionCursor>) {
	const table = chatOutboundEvaluation;

	const rows = await db
		.select({
			id: table.id,
			operationId: table.operationId,
			policyRevision: table.policyRevision,
			createdAt: table.createdAt,
			outcome: table.outcome,
			results: table.results,
			cursorTimestamp: sql<string>`to_char(${table.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
		})
		.from(table)
		.where(
			and(
				eq(table.ruleSetId, ruleSetId),
				ne(table.outcome, "allowed"),
				sql`${table.createdAt} >= now() - interval '30 days'`,
				cursor
					? sql`(${table.createdAt}, ${table.id}) < (${cursor.timestamp}::timestamp, ${cursor.id}::uuid)`
					: undefined,
			),
		)
		.orderBy(desc(table.createdAt), desc(table.id))
		.limit(51);

	const page = rows.slice(0, 50);
	const last = page.at(-1);

	return {
		data: page.map(({ cursorTimestamp: _timestamp, ...row }) => row),
		nextCursor:
			rows.length > 50 && last
				? Buffer.from(JSON.stringify({ timestamp: last.cursorTimestamp, id: last.id })).toString("base64url")
				: null,
	};
}

/** Called by the server maintenance timer; FK references retain revisions still in use. */
export async function pruneRuleEvaluations() {
	await db.delete(chatOutboundEvaluation).where(lt(chatOutboundEvaluation.createdAt, sql`now() - interval '30 days'`));
	await db
		.delete(chatOutboundRuleRevision)
		.where(
			and(
				lt(chatOutboundRuleRevision.createdAt, sql`now() - interval '30 days'`),
				sql`not exists (select 1 from ${chatOutboundEvaluation} e where e."ruleSetId" = ${chatOutboundRuleRevision.ruleSetId} and e."policyRevision" = ${chatOutboundRuleRevision.revision})`,
				sql`not exists (select 1 from ${chatOutboundRuleSet} s where s.id = ${chatOutboundRuleRevision.ruleSetId} and s.revision = ${chatOutboundRuleRevision.revision})`,
			),
		);
}
