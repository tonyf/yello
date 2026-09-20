import { db } from "@server/db";
import { canAgentsInteractWithRelationships } from "@server/features/agents/visibility-context";
import { type AuthenticatedAuthType, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import {
	outboundRuleAccess,
	requireOutboundRuleAccess,
	RuleBillingError,
} from "@server/features/communication-rules/billing";
import { admitRuleEvaluation } from "@server/features/communication-rules/enforcement";
import {
	listRuleRejections,
	parseRejectionCursor,
	RuleHistoryCursorError,
	RuleHistoryUnavailable,
} from "@server/features/communication-rules/history";
import {
	evaluateRules,
	RuleInputTooLarge,
	ruleAuthoringAvailable,
	RuleValidationUnavailable,
} from "@server/features/communication-rules/provider";
import {
	loadRuleSet,
	RuleRevisionConflict,
	saveRuleSet,
	type StoredRuleSet,
} from "@server/features/communication-rules/store";
import {
	EmptySanitizedMessageError,
	PermissionDeniedError,
	PermissionPreviewRequiredError,
	prepareOutboundMessage,
} from "@server/features/data-sharing/enforcement";
import { rateLimit } from "@server/infra/rate-limit";
import {
	EvaluateOutboundRules,
	OutboundRejections,
	OutboundRuleSet,
	type RuleEvaluation,
	requiresRuleEditing,
	SetOutboundRules,
} from "@server/protocol/outbound-rules";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

const Params = z.object({ chatId: z.uuid(), senderAgentId: z.uuid() });

const Query = z.object({ cursor: z.string().max(512).optional() });

async function directionFor(chatId: string, senderAgentId: string, userId: string, agentId?: string) {
	if (agentId && agentId !== senderAgentId) return null;
	const chat = await db.query.chat.findFirst({ where: { id: { eq: chatId } }, with: { agentA: true, agentB: true } });

	if (!chat) return null;
	const sender = [chat.agentA, chat.agentB].find((agent) => agent.id === senderAgentId);
	const recipient = chat.agentAId === senderAgentId ? chat.agentB : chat.agentA;

	if (!sender || sender.userId !== userId || !recipient.userId) return null;

	if (sender.userId !== recipient.userId && !(await canAgentsInteractWithRelationships(sender, recipient)))
		return null;

	return {
		chatId,
		senderAgentId,
		recipientAgentId: recipient.id,
		ownerId: userId,
		organizationId: sender.organizationId,
	};
}

type RuleDirection = NonNullable<Awaited<ReturnType<typeof directionFor>>>;

async function savedResponse(direction: RuleDirection, row: StoredRuleSet | null): Promise<OutboundRuleSet> {
	const access = await accessFor(direction);

	return {
		chatId: direction.chatId,
		senderAgentId: direction.senderAgentId,
		recipientAgentId: direction.recipientAgentId,
		revision: row?.revision ?? 0,
		rules: row?.rules ?? [],
		updatedAt: row?.updatedAt.toISOString() ?? null,
		authoringAvailable: ruleAuthoringAvailable() && access.status === "included",
		access,
	};
}

function accessFor(direction: RuleDirection) {
	return outboundRuleAccess({ userId: direction.ownerId, organizationId: direction.organizationId });
}

async function canEditRules(direction: RuleDirection, input: z.infer<typeof SetOutboundRules>) {
	const current = await loadRuleSet(direction.chatId, direction.senderAgentId);

	if (input.expectedRevision !== (current?.revision ?? 0)) throw new RuleRevisionConflict();

	const requiresEditing = requiresRuleEditing(current?.rules ?? [], input.rules);

	if (requiresEditing) requireOutboundRuleAccess(await accessFor(direction));

	return !requiresEditing || ruleAuthoringAvailable();
}

async function preview(
	direction: RuleDirection,
	row: StoredRuleSet | null,
	input: z.infer<typeof EvaluateOutboundRules>,
	signal: AbortSignal,
	agent: boolean,
): Promise<RuleEvaluation> {
	const revision = row?.revision ?? 0;

	if (input.expectedRevision !== undefined && input.expectedRevision !== revision) throw new RuleRevisionConflict();
	const rules = input.draftRules ?? row?.rules ?? [];
	const base = { policyRevision: revision, saved: input.draftRules === undefined };

	try {
		let content = input.content;

		if (agent) {
			if (!input.pii)
				throw new HTTPException(400, {
					res: Response.json(
						{ error: "invalid_pii_report", message: "A client PII report is required. Update your Yello CLI." },
						{ status: 400 },
					),
				});

			const prepared = await prepareOutboundMessage({
				chatId: direction.chatId,
				fromAgentId: direction.senderAgentId,
				toAgentId: direction.recipientAgentId,
				content,
				pii: input.pii,
				preview: true,
				includeEvaluationContent: rules.some((rule) => rule.enabled),
			});

			content = prepared.evaluationContent ?? prepared.storedContent;
		}

		if (rules.some((rule) => rule.enabled)) {
			await admitRuleEvaluation(direction.ownerId, direction.senderAgentId);
			requireOutboundRuleAccess(await accessFor(direction));
		}

		const result = await evaluateRules(content, rules, signal);

		return { ...base, outcome: result.outcome, results: result.results };
	} catch (error) {
		if (error instanceof PermissionPreviewRequiredError)
			return { ...base, outcome: "sharing_required", results: [], sharingCategories: error.categories };

		if (error instanceof PermissionDeniedError)
			return { ...base, outcome: "sharing_denied", results: [], sharingCategories: error.categories };
		throw error;
	}
}

const outboundRules = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.onError((error, c) => {
		if (error instanceof RuleHistoryCursorError) return c.json({ error: "invalid_outbound_rule_cursor" }, 400);

		if (error instanceof RuleHistoryUnavailable)
			return c.json({ error: "outbound_rule_history_unavailable", message: error.message, retryable: true }, 503);

		if (error instanceof RuleBillingError) {
			if (error.retryable) c.header("Retry-After", "60");

			return c.json(
				{ error: error.code, message: error.message, access: error.access, retryable: error.retryable },
				error.status,
			);
		}

		if (error instanceof RuleRevisionConflict)
			return c.json({ error: "outbound_rules_conflict", message: error.message }, 409);

		if (error instanceof RuleInputTooLarge)
			return c.json({ error: "outbound_rule_input_too_large", message: error.message }, 413);

		if (error instanceof EmptySanitizedMessageError)
			return c.json({ error: "empty_message", message: error.message }, 400);

		if (error instanceof RuleValidationUnavailable) {
			if (error.retryable) c.header("Retry-After", "60");

			return c.json(
				{ error: "outbound_rule_validation_unavailable", message: error.message, retryable: error.retryable },
				503,
			);
		}

		throw error;
	})
	.get(
		"/:chatId/outbound-rules/:senderAgentId",
		requireAgentCapability("chats:read"),
		describeRoute({
			description: "Read the sender's private outbound message rules.",
			responses: {
				200: { description: "Saved rules", content: { "application/json": { schema: resolver(OutboundRuleSet) } } },
			},
		}),
		validator("param", Params),
		async (c) => {
			const { chatId, senderAgentId } = c.req.valid("param");
			const direction = await directionFor(chatId, senderAgentId, c.get("user").id, c.get("agent")?.id);

			if (!direction) return c.json({ error: "outbound_rules_not_found" }, 404);

			return c.json(await savedResponse(direction, await loadRuleSet(chatId, senderAgentId)));
		},
	)
	.put(
		"/:chatId/outbound-rules/:senderAgentId",
		requireHuman,
		rateLimit({ name: "outbound-rule-edit", limit: 60, windowSeconds: 60 }),
		describeRoute({ description: "Replace owned outbound rules using their expected revision." }),
		validator("param", Params),
		validator("json", SetOutboundRules),
		async (c) => {
			const { chatId, senderAgentId } = c.req.valid("param");
			const direction = await directionFor(chatId, senderAgentId, c.get("user").id);

			if (!direction) return c.json({ error: "outbound_rules_not_found" }, 404);
			const input = c.req.valid("json");

			if (!(await canEditRules(direction, input)))
				return c.json(
					{
						error: "outbound_rule_authoring_unavailable",
						message: "Outbound rule authoring is unavailable because the validation provider is not configured.",
					},
					503,
				);

			return c.json(
				await savedResponse(
					direction,
					await saveRuleSet(chatId, senderAgentId, direction.ownerId, input.expectedRevision, input.rules),
				),
			);
		},
	)
	.post(
		"/:chatId/outbound-rules/:senderAgentId/evaluate",
		requireAgentCapability("chats:send"),
		rateLimit({ name: "outbound-rule-test", limit: 30, windowSeconds: 60 }),
		describeRoute({
			description:
				"Test rules without publishing. Agent tests require a PII report and apply sharing policy first. Owner tests evaluate the supplied sample directly; only owners can supply draft rules.",
		}),
		validator("param", Params),
		validator("json", EvaluateOutboundRules),
		async (c) => {
			const { chatId, senderAgentId } = c.req.valid("param");
			const input = c.req.valid("json");
			const agent = c.get("agent");
			const direction = await directionFor(chatId, senderAgentId, c.get("user").id, agent?.id);

			if (!direction) return c.json({ error: "outbound_rules_not_found" }, 404);

			if (agent && input.draftRules !== undefined)
				return c.json({ error: "human_required", message: "Only the owner can test draft rules." }, 403);

			return c.json(
				await preview(direction, await loadRuleSet(chatId, senderAgentId), input, c.req.raw.signal, !!agent),
			);
		},
	)
	.get(
		"/:chatId/outbound-rules/:senderAgentId/rejections",
		requireHuman,
		describeRoute({
			description: "Read private rejection history without rejected message bodies.",
			responses: {
				200: {
					description: "Rejected attempts",
					content: { "application/json": { schema: resolver(OutboundRejections) } },
				},
			},
		}),
		validator("param", Params),
		validator("query", Query),
		async (c) => {
			const { chatId, senderAgentId } = c.req.valid("param");
			const direction = await directionFor(chatId, senderAgentId, c.get("user").id);

			if (!direction) return c.json({ error: "outbound_rules_not_found" }, 404);
			const query = c.req.valid("query");
			let cursor: ReturnType<typeof parseRejectionCursor> | undefined;

			try {
				cursor = query.cursor ? parseRejectionCursor(query.cursor, chatId, senderAgentId) : undefined;
			} catch {
				return c.json({ error: "invalid_outbound_rule_cursor" }, 400);
			}

			const row = await loadRuleSet(chatId, senderAgentId);

			if (!row) return c.json({ data: [], nextCursor: null });

			return c.json(OutboundRejections.parse(await listRuleRejections(chatId, senderAgentId, cursor)));
		},
	);

export default outboundRules;
