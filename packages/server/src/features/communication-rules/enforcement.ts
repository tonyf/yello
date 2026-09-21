import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionRequiredError,
	prepareOutboundMessage,
} from "@server/features/data-sharing/enforcement";
import { publishDataSharingInvalidation } from "@server/features/data-sharing/events";
import { hashPiiValue } from "@server/features/data-sharing/pii";
import { logger } from "@server/infra/logger";
import { consumeRateLimit } from "@server/infra/rate-limit";
import { captureServerUsage } from "@server/infra/server-usage";
import { type OutboundRuleError, RULE_ERROR_STATUS } from "@server/protocol/outbound-rules";
import type { ServerUsageActor } from "@server/protocol/server-usage";
import type { PiiReport } from "@yellobook/privacy";
import { HTTPException } from "hono/http-exception";
import { outboundRuleAccess, requireOutboundRuleAccess, RuleBillingError } from "./billing";
import { appendRuleEvaluation, RuleHistoryUnavailable } from "./history";
import {
	evaluateRules,
	type EvaluatedRules,
	RULE_DECISION_VERSION,
	RuleInputTooLarge,
	ruleModel,
	RuleValidationUnavailable,
} from "./provider";
import { loadRuleSet, type StoredRuleSet } from "./store";

type RuleSend = {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	ownerId: string;
	organizationId: string | null;
	operationId: string;
	content: string;
	pii: PiiReport;
	signal?: AbortSignal;
};

type RuleFailure = RuleInputTooLarge | RuleValidationUnavailable | RuleBillingError;

export class OutboundSendRejected extends Error {
	readonly status;
	constructor(
		readonly body: OutboundRuleError,
		readonly retryAfterSeconds?: number,
	) {
		super(body.message);
		this.status = RULE_ERROR_STATUS[body.error];
	}
}

export async function admitRuleEvaluation(ownerId: string, senderAgentId: string) {
	const ownerDelay = await consumeRateLimit("outbound-rule-owner", ownerId, 120, 60);
	const agentDelay = await consumeRateLimit("outbound-rule-agent", senderAgentId, 60, 60);

	if (ownerDelay || agentDelay) throw new RuleValidationUnavailable("capacity");
}

export async function prepareRuleCheckedMessage(input: RuleSend) {
	const evaluationId = crypto.randomUUID();
	let snapshot: StoredRuleSet | null;

	try {
		snapshot = await loadRuleSet(input.chatId, input.fromAgentId);
	} catch {
		throw sendFailure(input, evaluationId, 0, new RuleValidationUnavailable("storage"));
	}

	if (!snapshot?.rules.some((rule) => rule.enabled)) return prepareOutboundMessage(input);

	return prepareWithRules(input, snapshot, evaluationId);
}

async function prepareWithRules(input: RuleSend, snapshot: StoredRuleSet, evaluationId: string) {
	const start = performance.now();
	let content = input.content;
	let evaluationState: "not_admitted" | "admitted" | "recorded" = "not_admitted";

	try {
		const prepared = await prepareOutboundMessage({ ...input, includeEvaluationContent: true });

		if (prepared.evaluationContent === undefined) throw new RuleValidationUnavailable("changed_content");
		content = prepared.evaluationContent;
		await admitRuleEvaluation(input.ownerId, input.fromAgentId);
		evaluationState = "admitted";
		requireOutboundRuleAccess(
			await outboundRuleAccess({ userId: input.ownerId, organizationId: input.organizationId }),
		);

		const evaluation = await evaluateSendRules(
			{ userId: input.ownerId, agentId: input.fromAgentId },
			content,
			snapshot.rules,
			input.signal,
		);

		await recordEvaluation(input, snapshot, evaluationId, content, start, evaluation);
		evaluationState = "recorded";

		if (evaluation.outcome !== "allowed") throw decisionRejection(input, snapshot.revision, evaluationId, evaluation);

		// Recheck sharing after both remote waits: model evaluation and S2 history append.
		const current = await prepareOutboundMessage({ ...input, preview: true, includeEvaluationContent: true });

		if (current.storedContent !== prepared.storedContent || current.evaluationContent !== content)
			throw new RuleValidationUnavailable("changed_content");
		input.signal?.throwIfAborted();

		return current;
	} catch (error) {
		if (
			error instanceof HTTPException ||
			error instanceof OutboundSendRejected ||
			error instanceof PermissionRequiredError ||
			error instanceof PermissionDeniedError ||
			error instanceof EmptySanitizedMessageError
		)
			throw error;

		if (error instanceof RuleHistoryUnavailable) {
			logger.warn("Outbound rule audit unavailable", { evaluationId });
			throw sendFailure(input, evaluationId, snapshot.revision, new RuleValidationUnavailable("storage"));
		}

		const failure = ruleFailure(error);

		// Admission rejection must not produce S2 traffic. A later sharing failure must not duplicate a recorded decision.
		if (evaluationState === "admitted") {
			try {
				await recordEvaluation(input, snapshot, evaluationId, content, start, undefined, failure);
			} catch {
				logger.warn("Outbound rule audit unavailable", { evaluationId });
			}
		}

		throw sendFailure(input, evaluationId, snapshot.revision, failure);
	}
}

function ruleFailure(cause: unknown): RuleFailure {
	return cause instanceof RuleInputTooLarge ||
		cause instanceof RuleValidationUnavailable ||
		cause instanceof RuleBillingError
		? cause
		: new RuleValidationUnavailable("storage");
}

function baseFailure(input: RuleSend, evaluationId: string, policyRevision: number) {
	return {
		chatId: input.chatId,
		senderAgentId: input.fromAgentId,
		operationId: input.operationId,
		evaluationId,
		policyRevision,
		mutation: "none" as const,
	};
}

function decisionRejection(input: RuleSend, revision: number, evaluationId: string, evaluation: EvaluatedRules) {
	const rejected = evaluation.outcome === "rejected";

	return new OutboundSendRejected({
		...baseFailure(input, evaluationId, revision),
		error: rejected ? "outbound_rule_rejected" : "outbound_rule_uncertain",
		message: rejected
			? "Message not sent: one or more outbound rules were violated."
			: "Message not sent: one or more outbound rules could not be verified.",
		retryable: false,
		failedRules: evaluation.results.filter((rule) => rule.outcome !== "complies"),
		nextAction: "revise_message_or_contact_owner",
	});
}

function sendFailure(input: RuleSend, evaluationId: string, revision: number, failure: RuleFailure) {
	const retryable =
		(failure instanceof RuleValidationUnavailable || failure instanceof RuleBillingError) && failure.retryable;

	return new OutboundSendRejected(
		{
			...baseFailure(input, evaluationId, revision),
			error:
				failure instanceof RuleBillingError
					? failure.code
					: failure instanceof RuleInputTooLarge
						? "outbound_rule_input_too_large"
						: "outbound_rule_validation_unavailable",
			message: failure.message,
			retryable,
			failedRules: [],
			billingOrganizationId: failure instanceof RuleBillingError ? failure.access.organizationId : undefined,
			nextAction: retryable
				? "retry_later"
				: failure instanceof RuleInputTooLarge
					? "revise_message_or_contact_owner"
					: "contact_owner",
		},
		retryable ? 60 : undefined,
	);
}

async function recordEvaluation(
	input: RuleSend,
	snapshot: StoredRuleSet,
	id: string,
	content: string,
	start: number,
	evaluation?: EvaluatedRules,
	failure?: RuleFailure,
) {
	const outcome =
		failure instanceof RuleBillingError && !failure.retryable
			? "plan_required"
			: failure instanceof RuleInputTooLarge
				? "too_large"
				: failure
					? "unavailable"
					: (evaluation?.outcome ?? "unavailable");

	await appendRuleEvaluation(
		{
			v: 1,
			type: "chat.outbound_rule_evaluation",
			id,
			chatId: input.chatId,
			senderAgentId: input.fromAgentId,
			ruleSetId: snapshot.id,
			policyRevision: snapshot.revision,
			rules: snapshot.rules,
			operationId: input.operationId,
			contentDigest: await hashPiiValue("secret", content),
			outcome,
			results: evaluation?.results ?? [],
			requestedModel: ruleModel(),
			returnedModel: evaluation?.model ?? null,
			decisionVersion: RULE_DECISION_VERSION,
			latencyMs: Math.round(performance.now() - start),
			inputTokens: evaluation?.inputTokens ?? null,
			outputTokens: evaluation?.outputTokens ?? null,
			createdAt: new Date().toISOString(),
		},
		input.signal,
	);
	logger.info("Outbound rules evaluated", {
		evaluationId: id,
		outcome,
		latencyMs: Math.round(performance.now() - start),
		inputTokens: evaluation?.inputTokens,
		outputTokens: evaluation?.outputTokens,
	});

	if (outcome !== "allowed")
		publishDataSharingInvalidation({
			chatId: input.chatId,
			senderAgentId: input.fromAgentId,
			kind: "outbound_rejections",
		});
}

async function evaluateSendRules(
	actor: ServerUsageActor,
	...input: Parameters<typeof evaluateRules>
): Promise<EvaluatedRules> {
	let evaluation: EvaluatedRules;

	try {
		evaluation = await evaluateRules(...input);
	} catch (error) {
		captureServerUsage({ event: "outbound_check_completed", outcome: "unavailable" }, actor);
		throw error;
	}

	captureServerUsage(
		{
			event: "outbound_check_completed",
			outcome: evaluation.outcome === "allowed" ? "allowed" : "blocked",
		},
		actor,
	);

	return evaluation;
}
