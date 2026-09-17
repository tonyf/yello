import { AppendInput, AppendRecord, type S2Basin, S2Error } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { chatOutboundRuleSet } from "@server/db/schema";
import { getS2Basin } from "@server/infra/s2";
import { Position, positionNumber } from "@server/protocol/directional";
import { OutboundRejection, OutboundRules } from "@server/protocol/outbound-rules";
import { eq } from "drizzle-orm";
import { z } from "zod";

const HISTORY_PAGE_SIZE = 50;

const HISTORY_TIMEOUT_MS = 5_000;

export const RuleEvaluationEvent = OutboundRejection.extend({
	v: z.literal(1),
	type: z.literal("chat.outbound_rule_evaluation"),
	chatId: z.uuid(),
	senderAgentId: z.uuid(),
	ruleSetId: z.uuid(),
	rules: OutboundRules,
	outcome: z.enum(["allowed", "rejected", "uncertain", "unavailable", "too_large", "plan_required"]),
	contentDigest: z.string(),
	requestedModel: z.string(),
	returnedModel: z.string().nullable(),
	decisionVersion: z.string(),
	latencyMs: z.number().int().nonnegative(),
	inputTokens: z.number().int().nonnegative().nullable(),
	outputTokens: z.number().int().nonnegative().nullable(),
}).strict();

export type RuleEvaluationEvent = z.infer<typeof RuleEvaluationEvent>;

const RejectionCursor = z.strictObject({ stream: z.string(), before: Position });

export class RuleHistoryUnavailable extends Error {
	constructor() {
		super("Outbound rule history is temporarily unavailable.");
	}
}

export class RuleHistoryCursorError extends Error {}

export function ruleHistoryStream(chatId: string, senderAgentId: string) {
	return `chats/${chatId}/outbound-rules/${senderAgentId}`;
}

/** Called inside the rule-save transaction, before the new rules become visible. */
export async function createRuleHistory(chatId: string, senderAgentId: string) {
	try {
		await getS2Basin().streams.create(
			{ stream: ruleHistoryStream(chatId, senderAgentId), config: { retentionPolicy: { infinite: {} } } },
			{ signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) },
		);
	} catch (error) {
		if (!(error instanceof S2Error && error.status === 409)) throw new RuleHistoryUnavailable();
	}
}

export async function appendRuleEvaluation(event: RuleEvaluationEvent, signal?: AbortSignal) {
	try {
		const record = RuleEvaluationEvent.parse(event);
		const deadline = AbortSignal.timeout(HISTORY_TIMEOUT_MS);
		const options = { signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
		await db.transaction(async (tx) => {
			// Chat/profile deletion must wait for this append before removing its S2 streams.
			const [existing] = await tx
				.select({ id: chatOutboundRuleSet.id })
				.from(chatOutboundRuleSet)
				.where(eq(chatOutboundRuleSet.id, record.ruleSetId))
				.for("key share");

			if (!existing) throw new RuleHistoryUnavailable();
			await getS2Basin()
				.stream(ruleHistoryStream(record.chatId, record.senderAgentId))
				.append(AppendInput.create([AppendRecord.string({ body: JSON.stringify(record) })]), options);
		});
	} catch {
		// The append may have committed even when its acknowledgment was lost. Never retry it here.
		throw new RuleHistoryUnavailable();
	}
}

export function parseRejectionCursor(cursor: string, chatId: string, senderAgentId: string) {
	const parsed = RejectionCursor.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));

	if (parsed.stream !== ruleHistoryStream(chatId, senderAgentId)) throw new RuleHistoryCursorError();

	return parsed;
}

export async function listRuleRejections(
	chatId: string,
	senderAgentId: string,
	cursor?: z.infer<typeof RejectionCursor>,
) {
	try {
		const streamName = ruleHistoryStream(chatId, senderAgentId);
		const stream = getS2Basin().stream(streamName);
		const options = { signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) };
		const { tail } = await stream.checkTail(options);
		const end = cursor ? positionNumber(cursor.before) : positionNumber(String(tail.seqNum));

		if (end > tail.seqNum) throw new RuleHistoryCursorError();
		const start = Math.max(0, end - HISTORY_PAGE_SIZE);
		const records = await readHistoryWindow(stream, start, end, options.signal);
		const data: z.infer<typeof OutboundRejection>[] = [];

		for (const event of records) {
			if (event.chatId !== chatId || event.senderAgentId !== senderAgentId) throw new RuleHistoryUnavailable();

			if (event.outcome !== "allowed") data.push(OutboundRejection.parse(event));
		}

		return {
			data: data.reverse(),
			nextCursor: start
				? Buffer.from(JSON.stringify({ stream: streamName, before: String(start) })).toString("base64url")
				: null,
		};
	} catch (error) {
		if (error instanceof RuleHistoryCursorError) throw error;
		throw new RuleHistoryUnavailable();
	}
}

/** Bound each history page by examined events, even when successful sends dominate. */
async function readHistoryWindow(
	stream: ReturnType<S2Basin["stream"]>,
	start: number,
	end: number,
	signal: AbortSignal,
) {
	const events: RuleEvaluationEvent[] = [];
	let position = start;

	while (position < end) {
		const { records } = await stream.read(
			{ start: { from: { seqNum: position }, clamp: false }, stop: { limits: { count: end - position } } },
			{ signal },
		);

		if (!records.length) throw new RuleHistoryUnavailable();

		for (const record of records) {
			if (record.seqNum !== position || position >= end) throw new RuleHistoryUnavailable();
			events.push(RuleEvaluationEvent.parse(JSON.parse(record.body)));
			position++;
		}
	}

	return events;
}
