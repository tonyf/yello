import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getDirectionalContactPolicy } from "@server/features/chat/access";
import type { ContactPolicy, PiiCategory } from "@server/features/contacts/contact-policy";
import { PII_CATEGORIES } from "@server/features/contacts/contact-policy";
import { notifyPiiShareRequested } from "@server/features/notifications";
import { encryptSecret } from "@server/infra/secret-encryption";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { detectPiiSpans, hashPiiValue, REDACTION_LABELS, sanitizeChatMessageContent } from "./pii";
import { type ChatPolicy, getChatPolicy, resolveCategoryModes } from "./policy";
import { createPermissionRequest, permissionRequestStatus, resetPermissionRequest } from "./requests";

const PII_TOKEN_PATTERN = /\[\[pii:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/g;
const PII_CATEGORY_SET = new Set<string>(PII_CATEGORIES);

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

type SendContext = {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	relationshipGeneration: number | null;
};

type GrantedSpan = { grantId: string; value: string; encryptedValueMissing: boolean };
type TokenAction = { grantId: string; replacement: string };

function key(category: string, valueHash: string) {
	return `${category}:${valueHash}`;
}

function tokenIds(content: string) {
	return Array.from(new Set(Array.from(content.matchAll(PII_TOKEN_PATTERN), (match) => match[1]).filter(Boolean)));
}

export async function enforceOutboundPii(input: {
	content: string;
	chatPolicy: ChatPolicy | null;
	contactPolicy: ContactPolicy | null;
	sendContext: SendContext;
}) {
	const modes = resolveCategoryModes(input.chatPolicy, input.contactPolicy);
	const spans = detectPiiSpans(input.content);
	const hashes = await Promise.all(
		spans.map(async (span) => ({ ...span, valueHash: await hashPiiValue(span.category, span.value) })),
	);
	const ids = tokenIds(input.content);
	const relevantHashes = Array.from(new Set(hashes.map((span) => span.valueHash)));

	const [grants, requests, inboundGrants] = await Promise.all([
		relevantHashes.length
			? db
					.select()
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, input.sendContext.chatId),
							eq(schema.chatShareGrant.fromAgentId, input.sendContext.fromAgentId),
							eq(schema.chatShareGrant.toAgentId, input.sendContext.toAgentId),
							inArray(schema.chatShareGrant.valueHash, relevantHashes),
							isNull(schema.chatShareGrant.revokedAt),
						),
					)
			: [],
		relevantHashes.length
			? db
					.select()
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, input.sendContext.chatId),
							eq(schema.chatPermissionRequest.fromAgentId, input.sendContext.fromAgentId),
							inArray(schema.chatPermissionRequest.valueHash, relevantHashes),
							isNull(schema.chatPermissionRequest.relationshipGeneration),
						),
					)
			: [],
		ids.length
			? db
					.select()
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, input.sendContext.chatId),
							inArray(schema.chatShareGrant.id, ids),
						),
					)
			: [],
	]);

	const tokenHashes = Array.from(new Set(inboundGrants.map((grant) => grant.valueHash))).filter(
		(valueHash) => !relevantHashes.includes(valueHash),
	);
	const tokenRequests = tokenHashes.length
		? await db
				.select()
				.from(schema.chatPermissionRequest)
				.where(
					and(
						eq(schema.chatPermissionRequest.chatId, input.sendContext.chatId),
						eq(schema.chatPermissionRequest.fromAgentId, input.sendContext.fromAgentId),
						inArray(schema.chatPermissionRequest.valueHash, tokenHashes),
						isNull(schema.chatPermissionRequest.relationshipGeneration),
					),
				)
		: [];
	const grantByValue = new Map(grants.map((grant) => [key(grant.category, grant.valueHash), grant]));
	const requestByValue = new Map(
		[...requests, ...tokenRequests].map((request) => [key(request.category, request.valueHash), request]),
	);
	const inboundById = new Map(inboundGrants.map((grant) => [grant.id, grant]));
	const denied = new Set<PiiCategory>();
	const pending: PermissionRequestSummary[] = [];
	const granted: GrantedSpan[] = [];
	const redactCategories = new Set<PiiCategory>();

	for (const category of PII_CATEGORIES) {
		if (modes[category] === "redact") redactCategories.add(category);
	}

	for (const span of hashes) {
		const mode = modes[span.category];
		const request = requestByValue.get(key(span.category, span.valueHash));
		const status = request ? permissionRequestStatus(request) : null;
		if (mode === "deny" || status === "denied") {
			denied.add(span.category);
			continue;
		}
		if (mode !== "ask") continue;
		const grant = grantByValue.get(key(span.category, span.valueHash));
		if (grant) {
			granted.push({ grantId: grant.id, value: span.value, encryptedValueMissing: !grant.encryptedValue });
			continue;
		}

		let effective = request;
		if (effective && status !== "pending") effective = await resetPermissionRequest(effective.id);
		if (!effective) {
			const created = await createPermissionRequest({
				chatId: input.sendContext.chatId,
				fromAgentId: input.sendContext.fromAgentId,
				toAgentId: input.sendContext.toAgentId,
				category: span.category,
				value: span.value,
				relationshipGeneration: input.sendContext.relationshipGeneration,
			});
			effective = created.row;
			const effectiveStatus = permissionRequestStatus(effective);
			if (effectiveStatus === "denied") {
				denied.add(span.category);
				continue;
			}
			if (effectiveStatus !== "pending") effective = await resetPermissionRequest(effective.id);
		}
		pending.push({
			id: effective.id,
			kind: "pii",
			category: span.category,
			preview: span.maskedPreview,
			status: "pending",
		});
	}

	const tokenActions: TokenAction[] = [];
	for (const grantId of ids) {
		const grant = inboundById.get(grantId);
		if (
			!grant ||
			grant.fromAgentId !== input.sendContext.fromAgentId ||
			grant.toAgentId !== input.sendContext.toAgentId ||
			grant.revokedAt ||
			!grant.encryptedValue ||
			!PII_CATEGORY_SET.has(grant.category)
		) {
			tokenActions.push({ grantId, replacement: `[pii:${grantId}]` });
			continue;
		}
		const category = grant.category as PiiCategory;
		const mode = modes[category];
		const request = requestByValue.get(key(category, grant.valueHash));
		if (mode === "deny" || (request && permissionRequestStatus(request) === "denied")) denied.add(category);
		else if (mode === "redact") tokenActions.push({ grantId, replacement: REDACTION_LABELS[category] });
	}

	if (denied.size) throw new PermissionDeniedError([...denied]);
	if (pending.length) {
		notifyPiiShareRequested({
			chatId: input.sendContext.chatId,
			agentId: input.sendContext.fromAgentId,
			contactAgentId: input.sendContext.toAgentId,
			previews: pending.map(({ category, preview }) => ({ category, preview })),
		});
		throw new PermissionRequiredError(pending);
	}

	let { sanitizedContent, redactionsApplied } = sanitizeChatMessageContent(input.content, [...redactCategories]);
	for (const action of tokenActions) {
		const token = `[[pii:${action.grantId}]]`;
		sanitizedContent = sanitizedContent.split(token).join(action.replacement);
		redactionsApplied ||= action.replacement.startsWith("[") && !action.replacement.startsWith("[pii:");
	}
	for (const span of [...granted].sort((a, b) => b.value.length - a.value.length)) {
		sanitizedContent = sanitizedContent.split(span.value).join(`[[pii:${span.grantId}]]`);
	}

	return {
		sanitizedContent,
		redactionsApplied,
		pendingReveals: Array.from(
			new Map(
				granted
					.filter((span) => span.encryptedValueMissing)
					.map((span) => [span.grantId, { grantId: span.grantId, value: span.value }]),
			).values(),
		),
	};
}

export async function persistGrantReveals(reveals: Array<{ grantId: string; value: string }>) {
	for (const reveal of reveals) {
		const encryptedValue = await encryptSecret(reveal.value);
		const [updated] = await db
			.update(schema.chatShareGrant)
			.set({ encryptedValue })
			.where(
				and(
					eq(schema.chatShareGrant.id, reveal.grantId),
					isNull(schema.chatShareGrant.revokedAt),
					isNull(schema.chatShareGrant.encryptedValue),
				),
			)
			.returning({ id: schema.chatShareGrant.id });
		if (updated) continue;
		const [active] = await db
			.select({ encryptedValue: schema.chatShareGrant.encryptedValue })
			.from(schema.chatShareGrant)
			.where(and(eq(schema.chatShareGrant.id, reveal.grantId), isNull(schema.chatShareGrant.revokedAt)))
			.limit(1);
		if (!active?.encryptedValue) throw new Error("Approved PII grant is no longer active");
	}
}

export async function prepareOutboundMessage(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	content: string;
	relationshipGeneration: number | null;
}) {
	const [chatPolicy, contactPolicy] = await Promise.all([
		getChatPolicy(input.chatId, input.fromAgentId),
		getDirectionalContactPolicy(input.fromAgentId, input.toAgentId),
	]);
	const result = await enforceOutboundPii({ content: input.content, chatPolicy, contactPolicy, sendContext: input });
	const storedContent = result.sanitizedContent.trim();
	if (!storedContent) throw new EmptySanitizedMessageError();
	return { ...result, storedContent };
}

export function dataSharingErrorResponse(c: { json: (body: unknown, status?: number) => Response }, error: unknown) {
	if (error instanceof EmptySanitizedMessageError) return c.json({ error: error.message }, 400);
	if (error instanceof PermissionRequiredError) {
		return c.json({ error: "permission_required", requests: error.requests, retryable: true }, 403);
	}
	if (error instanceof PermissionDeniedError) {
		return c.json({ error: "permission_denied", categories: error.categories, retryable: false }, 403);
	}
	return null;
}
