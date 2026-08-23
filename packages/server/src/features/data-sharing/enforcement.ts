import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getDirectionalConnectionPolicy } from "@server/features/chat/access";
import type { ConnectionPolicy, PiiCategory } from "@server/features/connections/policy";
import { PII_CATEGORIES } from "@server/features/connections/policy";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { grantRevealIsPending } from "./grant-reveals";
import { detectPiiSpans, hashPiiValue, REDACTION_LABELS, sanitizeChatMessageContent } from "./pii";
import { type ChatPolicy, getChatPolicy, resolveCategoryModes } from "./policy";
import { createPermissionRequest, permissionRequestStatus, resetPermissionRequest } from "./requests";

const PII_TOKEN_PATTERN = /\[\[pii:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/g;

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
type PermissionRequest = typeof schema.chatPermissionRequest.$inferSelect;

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

function extractTokenGrantIds(content: string) {
	return [...new Set(Array.from(content.matchAll(PII_TOKEN_PATTERN), (match) => match[1]).filter(Boolean))];
}

async function hashDetectedSpans(content: string): Promise<HashedSpan[]> {
	return Promise.all(
		detectPiiSpans(content).map(async (span) => ({
			...span,
			valueHash: await hashPiiValue(span.category, span.value),
		})),
	);
}

async function loadState(content: string, context: SendContext) {
	const spans = await hashDetectedSpans(content);
	const tokenGrantIds = extractTokenGrantIds(content);

	const valueHashes = [...new Set(spans.map((span) => span.valueHash))];

	const [grants, requests, tokenGrants] = await Promise.all([
		valueHashes.length
			? db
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
			? db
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
			? db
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
	 * A token may refer to a value not present literally in this
	 * message, so load permission state for those hashes too.
	 */
	const tokenHashes = [...new Set(tokenGrants.map((grant) => grant.valueHash))].filter(
		(hash) => !valueHashes.includes(hash),
	);

	const tokenRequests = tokenHashes.length
		? await db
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
) {
	const denied = new Set<PiiCategory>();
	const pending: PermissionRequestSummary[] = [];
	const granted: GrantedSpan[] = [];

	for (const span of spans) {
		const key = valueKey(span.category, span.valueHash);
		const mode = modes[span.category];

		const request = requests.get(key);
		const status = request ? permissionRequestStatus(request) : null;

		if (mode === "deny" || status === "denied") {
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

		let effectiveRequest = request;

		if (effectiveRequest && permissionRequestStatus(effectiveRequest) !== "pending") {
			effectiveRequest = await resetPermissionRequest(effectiveRequest.id);
		}

		if (!effectiveRequest) {
			const created = await createPermissionRequest({
				chatId: context.chatId,
				fromAgentId: context.fromAgentId,
				toAgentId: context.toAgentId,
				category: span.category,
				value: span.value,
			});

			effectiveRequest = created.row;

			const createdStatus = permissionRequestStatus(effectiveRequest);

			if (createdStatus === "denied") {
				denied.add(span.category);
				continue;
			}

			if (createdStatus !== "pending") {
				effectiveRequest = await resetPermissionRequest(effectiveRequest.id);
			}
		}

		pending.push({
			id: effectiveRequest.id,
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

		const category = grant.category as PiiCategory;
		const mode = modes[category];

		const request = requests.get(valueKey(category, grant.valueHash));

		if (mode === "deny" || (request && permissionRequestStatus(request) === "denied")) {
			denied.add(category);
		} else if (mode === "redact") {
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
	 * Longer values first so overlapping values don't cause
	 * shorter strings to consume longer ones.
	 */
	for (const span of [...granted].sort((a, b) => b.value.length - a.value.length)) {
		sanitizedContent = sanitizedContent.split(span.value).join(`[[pii:${span.grantId}]]`);
	}

	return {
		sanitizedContent,
		redactionsApplied,
	};
}

export async function enforceOutboundPii(input: {
	content: string;
	chatPolicy: ChatPolicy | null;
	connectionPolicy: ConnectionPolicy | null;
	context: SendContext;
}) {
	const modes = resolveCategoryModes(input.chatPolicy, input.connectionPolicy);

	const state = await loadState(input.content, input.context);

	const spans = await evaluateSpans(input.context, state.spans, state.grants, state.requests, modes);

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

	const redactCategories = PII_CATEGORIES.filter((category) => modes[category] === "redact");

	const rendered = renderContent(input.content, redactCategories, spans.granted, tokens.replacements);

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

export async function prepareOutboundMessage(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	content: string;
}) {
	const [chatPolicy, connectionPolicy] = await Promise.all([
		getChatPolicy(input.chatId, input.fromAgentId),
		getDirectionalConnectionPolicy(input.fromAgentId, input.toAgentId),
	]);

	const result = await enforceOutboundPii({
		content: input.content,
		chatPolicy,
		connectionPolicy,
		context: {
			chatId: input.chatId,
			fromAgentId: input.fromAgentId,
			toAgentId: input.toAgentId,
		},
	});

	const storedContent = result.sanitizedContent.trim();

	if (!storedContent) {
		throw new EmptySanitizedMessageError();
	}

	return {
		...result,
		storedContent,
	};
}
