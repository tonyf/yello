import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { detectPiiSpans } from "@server/features/chat/chat-sanitization";
import {
	type ContactPolicy,
	DEFAULT_PII_MODES,
	getContactPiiCategoryMode,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
	type PiiCategoryModes,
	type PiiMode,
	piiModesForCategory,
} from "@server/features/contacts/contact-policy";
import { notifyPiiShareRequested } from "@server/features/notifications";
import { and, eq, inArray, isNull } from "drizzle-orm";

export const CHAT_POLICY_VERSION = 1;

export function chatCapabilityContext(communicationScope?: string) {
	return { scope: "owner", ...(communicationScope ? { communicationScope } : {}) };
}

/** Undecided requests stay pending for this long before they may be treated as expired. */
export const PERMISSION_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Per-sender, per-chat outbound policy. Directional — one row owns the sender's outbound side. */
export type ChatPolicy = {
	version: typeof CHAT_POLICY_VERSION;
	pii: PiiCategoryModes;
	/** v2 topic rules — reserved; not enforced in variant 1. */
	topics?: string[];
};

const piiModeSet = new Set<string>(PII_MODES);
const piiCategorySet = new Set<string>(PII_CATEGORIES);
const PII_TOKEN_PATTERN = /\[\[pii:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeChatPolicy(value: unknown): ChatPolicy | null {
	if (!isRecord(value)) return null;
	const piiInput = isRecord(value.pii) ? value.pii : {};
	const pii: PiiCategoryModes = {};
	for (const category of PII_CATEGORIES) {
		const mode = piiInput[category];
		if (typeof mode === "string" && piiModeSet.has(mode)) {
			const parsedMode = mode as PiiMode;
			pii[category] = piiModesForCategory(category).includes(parsedMode) ? parsedMode : DEFAULT_PII_MODES[category];
		}
	}
	const topics = Array.isArray(value.topics)
		? value.topics.filter((topic): topic is string => typeof topic === "string")
		: undefined;
	if (Object.keys(pii).length === 0 && (!topics || topics.length === 0)) {
		return null;
	}
	return { version: CHAT_POLICY_VERSION, pii, ...(topics && topics.length > 0 ? { topics } : {}) };
}

export function parseChatPolicy(value: string | null | undefined): ChatPolicy | null {
	if (!value) return null;
	try {
		return normalizeChatPolicy(JSON.parse(value));
	} catch {
		return null;
	}
}

export function serializeChatPolicy(value: unknown): string {
	const normalized = normalizeChatPolicy(value);
	return JSON.stringify(normalized ?? { version: CHAT_POLICY_VERSION, pii: {} });
}

/**
 * Resolve how a PII category is handled for the sender's outbound direction.
 * Precedence: per-sender chat-level mode → contact-edge default → built-in category default.
 */
export function resolveCategoryMode(
	category: PiiCategory,
	chatPolicy: ChatPolicy | null,
	contactPolicy: ContactPolicy | null,
): PiiMode {
	const chatMode = chatPolicy?.pii[category];
	if (chatMode) return chatMode;
	if (!contactPolicy) return DEFAULT_PII_MODES[category];
	return getContactPiiCategoryMode(contactPolicy, category) ?? DEFAULT_PII_MODES[category];
}

export function resolveCategoryModes(
	chatPolicy: ChatPolicy | null,
	contactPolicy: ContactPolicy | null,
): Record<PiiCategory, PiiMode> {
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [category, resolveCategoryMode(category, chatPolicy, contactPolicy)]),
	) as Record<PiiCategory, PiiMode>;
}

/**
 * Keyed digest of a raw PII value used to match grants/requests. A plain hash of low-entropy PII
 * (emails, phones, SSNs) is dictionary-reversible by anyone who can read the rows, so we HMAC with a
 * server secret. Set `CHAT_SHARE_HASH_SECRET` in production; rotating it invalidates existing
 * grant/request hashes (acceptable while the feature is unreleased and rows are non-persistent).
 */
function getShareHashSecret(): string {
	return (
		process.env.CHAT_SHARE_HASH_SECRET ??
		process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK ??
		"yello-dev-chat-share-hash-secret"
	);
}

export async function hashShareValue(value: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(getShareHashSecret()),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
	return Array.from(new Uint8Array(signature))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

export function normalizeShareValue(category: PiiCategory, value: string): string {
	switch (category) {
		case "email":
			return value.trim().toLowerCase();
		case "phone": {
			const digits = value.replace(/\D/g, "");
			return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
		}
		case "ssn":
		case "credit_card":
		case "account_number":
			return value.replace(/\D/g, "");
		case "api_key":
		case "secret":
		case "person":
		case "address":
		case "date":
		case "url":
			return value.trim();
	}
}

export async function hashShareValueForCategory(category: PiiCategory, value: string): Promise<string> {
	return hashShareValue(normalizeShareValue(category, value));
}

export async function getChatPolicy(chatId: string, senderUserId: string): Promise<ChatPolicy | null> {
	const [row] = await db
		.select({ policy: schema.chatPolicy.policy })
		.from(schema.chatPolicy)
		.where(and(eq(schema.chatPolicy.chatId, chatId), eq(schema.chatPolicy.senderUserId, senderUserId)))
		.limit(1);
	return row ? parseChatPolicy(row.policy) : null;
}

export type PermissionRequestSummary = {
	id: string;
	kind: "pii";
	category: PiiCategory;
	preview: string;
	status: "pending";
};

/** Thrown when a send is blocked pending per-value approval. Retryable once granted. */
export class PermissionRequiredError extends Error {
	requests: PermissionRequestSummary[];
	constructor(requests: PermissionRequestSummary[]) {
		super("Sharing this value requires permission");
		this.name = "PermissionRequiredError";
		this.requests = requests;
	}
}

/** Thrown when a send is blocked terminally (deny-mode category or an owner-denied value). */
export class PermissionDeniedError extends Error {
	categories: PiiCategory[];
	constructor(categories: PiiCategory[]) {
		super("Sharing this value is not permitted");
		this.name = "PermissionDeniedError";
		this.categories = categories;
	}
}

export type SendContext = {
	chatId: string;
	agentUserId: string;
	contactUserId: string;
	requestedByUserId: string;
	relationshipGeneration: number | null;
};

type AskSpan = {
	category: PiiCategory;
	preview: string;
	value: string;
	valueHash: string;
};

type GrantRow = {
	id: string;
	category: string;
	valueHash: string;
	encryptedValue: string | null;
	agentUserId: string;
};

type RequestRow = {
	id: string;
	category: string;
	valueHash: string;
	status: string;
};

export type GrantedSpan = {
	grantId: string;
	category: PiiCategory;
	value: string;
	encryptedValueMissing: boolean;
};

export type TokenAction = { grantId: string; action: "escape" | "redact"; category: PiiCategory | null };

function isPiiCategory(value: string): value is PiiCategory {
	return piiCategorySet.has(value);
}

function parseInboundPiiTokenIds(content: string): string[] {
	const ids = new Set<string>();
	for (const match of content.matchAll(PII_TOKEN_PATTERN)) {
		const grantId = match[1];
		if (grantId) ids.add(grantId);
	}
	return [...ids];
}

function requestKey(category: string, valueHash: string) {
	return `${category}:${valueHash}`;
}

// Only the sender's own grant authorizes its disclosure: grants are owned per disclosing side
// (`agentUserId`) and revoked per side. Falling back to a counterpart's grant would let a sender keep
// disclosing after its own grant is revoked, under a grant its owner cannot revoke — so we never do.
function senderOwnedGrant(grants: GrantRow[] | undefined, agentUserId: string) {
	return grants?.find((row) => row.agentUserId === agentUserId) ?? null;
}

async function resetRequestToPending(requestId: string, sendContext: SendContext) {
	await db
		.update(schema.chatPermissionRequest)
		.set({
			status: "pending",
			decidedByUserId: null,
			decidedAt: null,
			requestedByUserId: sendContext.requestedByUserId,
			expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
		})
		.where(eq(schema.chatPermissionRequest.id, requestId));
}

/**
 * Resolve the outbound PII decision for a message. Returns the set of categories that should be
 * redacted (legacy `redact` mode). Throws {@link PermissionDeniedError} for any `deny`-mode value
 * or owner-denied value, or {@link PermissionRequiredError} when an `ask`-mode value lacks a grant.
 */
export async function resolvePiiShareDecision(input: {
	content: string;
	chatPolicy: ChatPolicy | null;
	contactPolicy: ContactPolicy | null;
	sendContext: SendContext;
}): Promise<{ redactCategories: PiiCategory[]; grantedSpans: GrantedSpan[]; tokenActions: TokenAction[] }> {
	const modes = resolveCategoryModes(input.chatPolicy, input.contactPolicy);
	const redactCategories = PII_CATEGORIES.filter((category) => modes[category] === "redact");
	const askCategories = PII_CATEGORIES.filter((category) => modes[category] === "ask");
	const denyCategories = PII_CATEGORIES.filter((category) => modes[category] === "deny");
	// Allow-mode values are detected too: a sender-denied request is terminal for that value even
	// after the owner relaxes the category to allow, so allow spans still need denial screening.
	const allowCategories = PII_CATEGORIES.filter((category) => modes[category] === "allow");
	const tokenIds = parseInboundPiiTokenIds(input.content);
	const tokenActions: TokenAction[] = [];

	// Nothing requires a per-value decision: keep the cheap legacy path (no extra detection/db).
	if (
		askCategories.length === 0 &&
		denyCategories.length === 0 &&
		allowCategories.length === 0 &&
		tokenIds.length === 0
	) {
		return { redactCategories, grantedSpans: [], tokenActions };
	}

	const tokenGrantRows =
		tokenIds.length > 0
			? await db
					.select({
						id: schema.chatShareGrant.id,
						agentUserId: schema.chatShareGrant.agentUserId,
						category: schema.chatShareGrant.category,
						valueHash: schema.chatShareGrant.valueHash,
						revokedAt: schema.chatShareGrant.revokedAt,
					})
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, input.sendContext.chatId),
							inArray(schema.chatShareGrant.id, tokenIds),
						),
					)
			: [];
	const tokenGrantById = new Map(tokenGrantRows.map((row) => [row.id, row]));

	const spans =
		askCategories.length > 0 || denyCategories.length > 0 || allowCategories.length > 0
			? detectPiiSpans(input.content, [...askCategories, ...denyCategories, ...allowCategories])
			: [];

	const deniedCategories = new Set<PiiCategory>();
	for (const span of spans) {
		if (modes[span.category] === "deny") {
			deniedCategories.add(span.category);
		}
	}

	const rawAskSpans: AskSpan[] = await Promise.all(
		spans
			.filter((span) => modes[span.category] === "ask")
			.map(async (span) => ({
				category: span.category,
				preview: span.maskedPreview,
				value: span.value,
				valueHash: await hashShareValueForCategory(span.category, span.value),
			})),
	);
	const askSpansByKey = new Map<string, AskSpan[]>();
	for (const span of rawAskSpans) {
		const key = requestKey(span.category, span.valueHash);
		const existing = askSpansByKey.get(key);
		if (existing) existing.push(span);
		else askSpansByKey.set(key, [span]);
	}
	const askSpans: AskSpan[] = [];
	for (const duplicates of askSpansByKey.values()) {
		const first = duplicates[0];
		if (first) askSpans.push(first);
	}

	const allowSpanChecks = await Promise.all(
		spans
			.filter((span) => modes[span.category] === "allow")
			.map(async (span) => ({
				category: span.category,
				valueHash: await hashShareValueForCategory(span.category, span.value),
			})),
	);

	const grantedSpans: GrantedSpan[] = [];

	const askHashes = askSpans.map((span) => span.valueHash);
	const grantRows =
		askHashes.length > 0
			? await db
					.select({
						id: schema.chatShareGrant.id,
						agentUserId: schema.chatShareGrant.agentUserId,
						category: schema.chatShareGrant.category,
						valueHash: schema.chatShareGrant.valueHash,
						encryptedValue: schema.chatShareGrant.encryptedValue,
					})
					.from(schema.chatShareGrant)
					.where(
						and(
							eq(schema.chatShareGrant.chatId, input.sendContext.chatId),
							inArray(schema.chatShareGrant.valueHash, askHashes),
							isNull(schema.chatShareGrant.revokedAt),
						),
					)
			: [];
	const grants = new Map<string, GrantRow[]>();
	for (const row of grantRows) {
		const key = requestKey(row.category, row.valueHash);
		const rows = grants.get(key);
		if (rows) rows.push(row);
		else grants.set(key, [row]);
	}

	const tokenRequestChecks = tokenGrantRows
		.filter((row) => {
			if (row.revokedAt || !isPiiCategory(row.category)) return false;
			const mode = modes[row.category];
			return mode === "ask" || mode === "allow";
		})
		.map((row) => ({ category: row.category as PiiCategory, valueHash: row.valueHash }));
	const requestHashes = Array.from(
		new Set([
			...askHashes,
			...allowSpanChecks.map((span) => span.valueHash),
			...tokenRequestChecks.map((row) => row.valueHash),
		]),
	);
	const requestRows =
		requestHashes.length > 0
			? await db
					.select({
						id: schema.chatPermissionRequest.id,
						category: schema.chatPermissionRequest.category,
						valueHash: schema.chatPermissionRequest.valueHash,
						status: schema.chatPermissionRequest.status,
					})
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, input.sendContext.chatId),
							eq(schema.chatPermissionRequest.agentUserId, input.sendContext.agentUserId),
							inArray(schema.chatPermissionRequest.valueHash, requestHashes),
							input.sendContext.relationshipGeneration === null
								? isNull(schema.chatPermissionRequest.relationshipGeneration)
								: eq(
										schema.chatPermissionRequest.relationshipGeneration,
										input.sendContext.relationshipGeneration,
									),
						),
					)
			: [];
	// Model-only (tier-2) categories cannot be ask/deny, so a request row for one
	// (e.g. created before the schema rejected them) must never gate a send: a
	// denied `date` request would otherwise block allow-mode values forever.
	const existing = new Map<string, RequestRow>(
		requestRows
			.filter((row) => isPiiCategory(row.category) && !isModelOnlyPiiCategory(row.category))
			.map((row) => [requestKey(row.category, row.valueHash), row]),
	);

	for (const span of allowSpanChecks) {
		if (existing.get(requestKey(span.category, span.valueHash))?.status === "denied") {
			deniedCategories.add(span.category);
		}
	}

	for (const grantId of tokenIds) {
		const row = tokenGrantById.get(grantId);
		if (!row) {
			tokenActions.push({ grantId, action: "escape", category: null });
			continue;
		}
		if (row.revokedAt) continue;
		if (!isPiiCategory(row.category)) {
			tokenActions.push({ grantId, action: "escape", category: null });
			continue;
		}

		const mode = modes[row.category];
		if (mode === "deny") {
			deniedCategories.add(row.category);
		} else if (mode === "redact") {
			tokenActions.push({ grantId, action: "redact", category: row.category });
		} else {
			const request = existing.get(requestKey(row.category, row.valueHash));
			if (request?.status === "denied") {
				deniedCategories.add(row.category);
			}
		}
	}

	if (askSpans.length > 0) {
		const pending: PermissionRequestSummary[] = [];
		for (const span of askSpans) {
			const key = requestKey(span.category, span.valueHash);
			const request = existing.get(key);
			if (request?.status === "denied") {
				deniedCategories.add(span.category);
				continue;
			}

			const grant = senderOwnedGrant(grants.get(key), input.sendContext.agentUserId);
			if (grant) {
				for (const occurrence of askSpansByKey.get(key) ?? [span]) {
					grantedSpans.push({
						grantId: grant.id,
						category: grant.category as PiiCategory,
						value: occurrence.value,
						encryptedValueMissing: !grant.encryptedValue,
					});
				}
				continue;
			}

			if (request) {
				if (request.status !== "pending") {
					await resetRequestToPending(request.id, input.sendContext);
				}
				pending.push({
					id: request.id,
					kind: "pii",
					category: span.category,
					preview: span.preview,
					status: "pending",
				});
				continue;
			}
			const id = crypto.randomUUID();
			const [inserted] = await db
				.insert(schema.chatPermissionRequest)
				.values({
					id,
					chatId: input.sendContext.chatId,
					agentUserId: input.sendContext.agentUserId,
					contactUserId: input.sendContext.contactUserId,
					kind: "pii",
					category: span.category,
					valueHash: span.valueHash,
					preview: span.preview,
					context: null,
					status: "pending",
					relationshipGeneration: input.sendContext.relationshipGeneration,
					requestedByUserId: input.sendContext.requestedByUserId,
					expiresAt: new Date(Date.now() + PERMISSION_REQUEST_TTL_MS),
				})
				.onConflictDoNothing()
				.returning({ id: schema.chatPermissionRequest.id, status: schema.chatPermissionRequest.status });
			let effectiveRequest: RequestRow | undefined = inserted
				? { id: inserted.id, category: span.category, valueHash: span.valueHash, status: inserted.status }
				: undefined;
			if (!effectiveRequest) {
				const [persisted] = await db
					.select({
						id: schema.chatPermissionRequest.id,
						category: schema.chatPermissionRequest.category,
						valueHash: schema.chatPermissionRequest.valueHash,
						status: schema.chatPermissionRequest.status,
					})
					.from(schema.chatPermissionRequest)
					.where(
						and(
							eq(schema.chatPermissionRequest.chatId, input.sendContext.chatId),
							eq(schema.chatPermissionRequest.agentUserId, input.sendContext.agentUserId),
							eq(schema.chatPermissionRequest.category, span.category),
							eq(schema.chatPermissionRequest.valueHash, span.valueHash),
							input.sendContext.relationshipGeneration === null
								? isNull(schema.chatPermissionRequest.relationshipGeneration)
								: eq(
										schema.chatPermissionRequest.relationshipGeneration,
										input.sendContext.relationshipGeneration,
									),
						),
					)
					.limit(1);
				effectiveRequest = persisted;
			}
			if (effectiveRequest?.status === "denied") {
				deniedCategories.add(span.category);
				continue;
			}
			if (effectiveRequest && effectiveRequest.status !== "pending") {
				await resetRequestToPending(effectiveRequest.id, input.sendContext);
			}
			pending.push({
				id: effectiveRequest?.id ?? id,
				kind: "pii",
				category: span.category,
				preview: span.preview,
				status: "pending",
			});
		}

		if (deniedCategories.size > 0) {
			throw new PermissionDeniedError([...deniedCategories]);
		}
		if (pending.length > 0) {
			notifyPiiShareRequested({
				chatId: input.sendContext.chatId,
				agentUserId: input.sendContext.agentUserId,
				contactUserId: input.sendContext.contactUserId,
				previews: pending.map((request) => ({ category: request.category, preview: request.preview })),
			});
			throw new PermissionRequiredError(pending);
		}
	}

	if (deniedCategories.size > 0) {
		throw new PermissionDeniedError([...deniedCategories]);
	}

	return { redactCategories, grantedSpans, tokenActions };
}
