import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { extractPiiRevealTokenIds, PII_CATEGORIES, type PiiCategory } from "@server/protocol/pii";
import type { ConnectionPolicy } from "@server/schemas/connection-requests";
import type { ChatPolicy } from "@server/schemas/permissions";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { grantRevealIsPending } from "./grant-reveals";
import { detectPiiSpans, hashPiiValue, resolveCategoryModes, sanitizeChatMessageContent } from "./pii";
import { REDACTION_LABELS } from "./pii-detection";
import { createPermissionRequest, resetPermissionRequest } from "./requests";

const PII_CATEGORY_SET = new Set<string>(PII_CATEGORIES);

type SendContext = {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
};

type HashedSpan = ReturnType<typeof detectPiiSpans>[number] & {
	valueHash: string;
};

type ShareGrant = typeof schema.chatShareGrant.$inferSelect;

type PermissionRequest = {
	id: string;
	status: "pending" | "approved" | "denied" | "expired" | null;
	expiresAt: Date | null;
};

type GrantedSpan = {
	grantId: string;
	value: string;
	encryptedValueMissing: boolean;
	revealPending: boolean;
};

export type PermissionRequestSummary = {
	id: string;
	kind: "pii";
	category: PiiCategory;
	preview: string;
	status: "pending";
};

export class PermissionRequiredError extends Error {
	constructor(public requests: PermissionRequestSummary[]) {
		super("Sharing this value requires permission");
		this.name = "PermissionRequiredError";
	}
}

export class PermissionDeniedError extends Error {
	constructor(public categories: PiiCategory[]) {
		super("Sharing this value is not permitted");
		this.name = "PermissionDeniedError";
	}
}

export class EmptySanitizedMessageError extends Error {
	constructor() {
		super("Message content is empty after sanitization");
		this.name = "EmptySanitizedMessageError";
	}
}

function valueKey(category: string, valueHash: string) {
	return `${category}:${valueHash}`;
}

function requestIsPending(request: PermissionRequest) {
	return request.status === "pending" && (request.expiresAt === null || request.expiresAt > new Date());
}

function extractTokenGrantIds(content: string) {
	return extractPiiRevealTokenIds(content);
}

async function hashDetectedSpans(content: string): Promise<HashedSpan[]> {
	return Promise.all(
		detectPiiSpans(content).map(async (span) => ({
			...span,
			valueHash: await hashPiiValue(span.category, span.value),
		})),
	);
}

async function loadState(content: string, context: SendContext, transaction?: DbTransaction) {
	const database = transaction ?? db;
	const spans = await hashDetectedSpans(content);
	const tokenGrantIds = extractTokenGrantIds(content);

	const valueHashes = [...new Set(spans.map((span) => span.valueHash))];

	const [grants, requests, tokenGrants] = await Promise.all([
		valueHashes.length
			? database
					.select()
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, context.chatId),
							eq(schema.chatShareGrant.fromAgentId, context.fromAgentId),
							eq(schema.chatShareGrant.toAgentId, context.toAgentId),
							inArray(schema.chatShareGrant.valueHash, valueHashes),
							isNull(schema.chatShareGrant.revokedAt),
						),
					)
			: [],

		valueHashes.length
			? database
					.select()
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, context.chatId),
							eq(schema.chatPermissionRequest.fromAgentId, context.fromAgentId),
							inArray(schema.chatPermissionRequest.valueHash, valueHashes),
						),
					)
			: [],

		tokenGrantIds.length
			? database
					.select()
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, context.chatId),
							inArray(schema.chatShareGrant.id, tokenGrantIds),
						),
					)
			: [],
	]);

	/*
	 * Tokens may reference values that do not appear literally in
	 * the message, so load their permission-request state too.
	 */
	const tokenHashes = [...new Set(tokenGrants.map((grant) => grant.valueHash))].filter(
		(hash) => !valueHashes.includes(hash),
	);

	const tokenRequests = tokenHashes.length
		? await database
				.select()
				.from(schema.chatPermissionRequest)
				.where(
					and(
						eq(schema.chatPermissionRequest.chatId, context.chatId),
						eq(schema.chatPermissionRequest.fromAgentId, context.fromAgentId),
						inArray(schema.chatPermissionRequest.valueHash, tokenHashes),
					),
				)
		: [];

	return {
		spans,
		tokenGrantIds,

		grants: new Map(grants.map((grant) => [valueKey(grant.category, grant.valueHash), grant])),

		requests: new Map(
			[...requests, ...tokenRequests].map((request) => [valueKey(request.category, request.valueHash), request]),
		),

		tokenGrants: new Map(tokenGrants.map((grant) => [grant.id, grant])),
	};
}

async function evaluateSpans(
	context: SendContext,
	spans: HashedSpan[],
	grants: Map<string, ShareGrant>,
	requests: Map<string, PermissionRequest>,
	modes: ReturnType<typeof resolveCategoryModes>,
	transaction?: DbTransaction,
) {
	const denied = new Set<PiiCategory>();
	const pending: PermissionRequestSummary[] = [];
	const granted: GrantedSpan[] = [];

	for (const span of spans) {
		const key = valueKey(span.category, span.valueHash);

		const mode = modes[span.category];
		const request = requests.get(key);

		if (mode === "deny" || request?.status === "denied") {
			denied.add(span.category);
			continue;
		}

		if (mode !== "ask") {
			continue;
		}

		const grant = grants.get(key);

		if (grant) {
			granted.push({
				grantId: grant.id,
				value: span.value,
				encryptedValueMissing: !grant.encryptedValue,
				revealPending: !grant.encryptedValue || grantRevealIsPending(grant.encryptedValue),
			});

			continue;
		}

		const requestRow = await pendingSpanRequest(context, span, request, transaction);

		if (!requestRow) {
			denied.add(span.category);
			continue;
		}

		pending.push({
			id: requestRow.id,
			kind: "pii",
			category: span.category,
			preview: span.maskedPreview,
			status: "pending",
		});
	}

	return {
		denied,
		pending,
		granted,
	};
}

function evaluateTokens(
	context: SendContext,
	tokenGrantIds: string[],
	tokenGrants: Map<string, ShareGrant>,
	requests: Map<string, PermissionRequest>,
	modes: ReturnType<typeof resolveCategoryModes>,
	denied: Set<PiiCategory>,
) {
	const replacements = new Map<string, string>();
	const pendingDeliveries: string[] = [];

	for (const grantId of tokenGrantIds) {
		const grant = tokenGrants.get(grantId);

		if (
			!grant ||
			grant.fromAgentId !== context.fromAgentId ||
			grant.toAgentId !== context.toAgentId ||
			grant.revokedAt ||
			!grant.encryptedValue ||
			!PII_CATEGORY_SET.has(grant.category)
		) {
			replacements.set(grantId, `[pii:${grantId}]`);
			continue;
		}

		// SAFETY: PII_CATEGORY_SET membership was checked in the guard above.
		const category = grant.category as PiiCategory;

		const request = requests.get(valueKey(category, grant.valueHash));

		if (modes[category] === "deny" || request?.status === "denied") {
			denied.add(category);
		} else if (modes[category] === "redact") {
			replacements.set(grantId, REDACTION_LABELS[category]);
		} else if (grantRevealIsPending(grant.encryptedValue)) {
			pendingDeliveries.push(grant.id);
		}
	}

	return {
		replacements,
		pendingDeliveries,
	};
}

function renderContent(
	content: string,
	redactCategories: PiiCategory[],
	granted: GrantedSpan[],
	tokenReplacements: Map<string, string>,
) {
	let { sanitizedContent, redactionsApplied } = sanitizeChatMessageContent(content, redactCategories);

	for (const [grantId, replacement] of tokenReplacements) {
		sanitizedContent = sanitizedContent.split(`[[pii:${grantId}]]`).join(replacement);

		redactionsApplied ||= replacement.startsWith("[") && !replacement.startsWith("[pii:");
	}

	/*
	 * Replace longer values first so overlapping strings do not
	 * cause a shorter value to consume part of a longer one.
	 */
	for (const span of [...granted].sort((a, b) => b.value.length - a.value.length)) {
		sanitizedContent = sanitizedContent.split(span.value).join(`[[pii:${span.grantId}]]`);
	}

	return {
		sanitizedContent,
		redactionsApplied,
	};
}

export async function enforceOutboundPii(
	input: {
		content: string;
		chatPolicy: ChatPolicy | null;
		connectionPolicy: ConnectionPolicy | null;
		context: SendContext;
	},
	transaction?: DbTransaction,
) {
	const modes = resolveCategoryModes(input.chatPolicy, input.connectionPolicy);

	const state = await loadState(input.content, input.context, transaction);

	const spans = await evaluateSpans(input.context, state.spans, state.grants, state.requests, modes, transaction);

	const tokens = evaluateTokens(
		input.context,
		state.tokenGrantIds,
		state.tokenGrants,
		state.requests,
		modes,
		spans.denied,
	);

	if (spans.denied.size) {
		throw new PermissionDeniedError([...spans.denied]);
	}

	if (spans.pending.length) {
		throw new PermissionRequiredError(spans.pending);
	}

	const rendered = renderContent(
		input.content,
		PII_CATEGORIES.filter((category) => modes[category] === "redact"),
		spans.granted,
		tokens.replacements,
	);

	return {
		...rendered,

		pendingReveals: [
			...new Map(
				spans.granted
					.filter((span) => span.encryptedValueMissing)
					.map((span) => [
						span.grantId,
						{
							grantId: span.grantId,
							value: span.value,
						},
					]),
			).values(),
		],

		pendingRevealDeliveries: [
			...new Set([
				...spans.granted.filter((span) => span.revealPending).map((span) => span.grantId),
				...tokens.pendingDeliveries,
			]),
		],
	};
}

export async function prepareOutboundMessage(
	input: {
		chatId: string;
		fromAgentId: string;
		toAgentId: string;
		content: string;
	},
	transaction?: DbTransaction,
) {
	const database = transaction ?? db;

	/*
	 * Resolve the chat-specific override.
	 */
	const [chatPolicy, agents] = await Promise.all([
		database.query.chatPolicy.findFirst({
			where: {
				chatId: {
					eq: input.chatId,
				},
				senderAgentId: {
					eq: input.fromAgentId,
				},
			},
			columns: {
				policy: true,
			},
		}),

		database
			.select({
				id: schema.agentProfile.id,
				userId: schema.agentProfile.userId,
			})
			.from(schema.agentProfile)
			.where(inArray(schema.agentProfile.id, [input.fromAgentId, input.toAgentId])),
	]);

	const fromUserId = agents.find((agent) => agent.id === input.fromAgentId)?.userId;

	const toUserId = agents.find((agent) => agent.id === input.toAgentId)?.userId;

	/*
	 * Same-owner agents have no connection-level policy.
	 */
	const connectionPreference =
		fromUserId && toUserId && fromUserId !== toUserId
			? await database.query.connectionPreference.findFirst({
					where: {
						userId: {
							eq: fromUserId,
						},
						peerUserId: {
							eq: toUserId,
						},
					},
					columns: {
						policy: true,
					},
				})
			: null;

	const result = await enforceOutboundPii(
		{
			content: input.content,
			chatPolicy: chatPolicy?.policy ?? null,
			connectionPolicy: connectionPreference?.policy ?? null,
			context: {
				chatId: input.chatId,
				fromAgentId: input.fromAgentId,
				toAgentId: input.toAgentId,
			},
		},
		transaction,
	);

	const storedContent = result.sanitizedContent.trim();

	if (!storedContent) {
		throw new EmptySanitizedMessageError();
	}

	return {
		...result,
		storedContent,
	};
}

async function pendingSpanRequest(
	context: SendContext,
	span: HashedSpan,
	request: PermissionRequest | undefined,
	transaction?: DbTransaction,
) {
	let requestRow = request;

	/*
	 * Approved, denied, or expired requests can be reused for
	 * a new ask cycle.
	 */
	if (requestRow && !requestIsPending(requestRow)) {
		requestRow = await resetPermissionRequest(requestRow.id, undefined, transaction);
	}

	if (!requestRow) {
		const result = await createPermissionRequest(
			{
				chatId: context.chatId,
				fromAgentId: context.fromAgentId,
				toAgentId: context.toAgentId,
				category: span.category,
				value: span.value,
			},
			transaction,
		);

		/*
		 * createPermissionRequest may recover an existing row
		 * because the value tuple is unique.
		 */
		if (result.row.status === "denied") {
			return null;
		}

		requestRow = result.row;

		if (requestRow.status !== "pending" || (requestRow.expiresAt !== null && requestRow.expiresAt <= new Date())) {
			requestRow = await resetPermissionRequest(requestRow.id, undefined, transaction);
		}
	}

	return requestRow;
}
