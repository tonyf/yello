import { DEFAULT_PII_MODES, PII_CATEGORIES, type PiiCategory, type PiiMode } from "@server/protocol/pii";
import type { ConnectionPolicy } from "@server/schemas/connection-requests";
import type { ChatPolicy } from "@server/schemas/permissions";
import { CATEGORY_PATTERNS, globalPiiPattern, isLikelyCreditCard, REDACTION_LABELS } from "./pii-detection";

const DEFAULT_REDACTION_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact");

export type PiiSpan = { category: PiiCategory; value: string; maskedPreview: string };

type PiiMatch = { category: PiiCategory; value: string; start: number; end: number };

export function detectPiiSpans(content: string, categories: readonly PiiCategory[] = PII_CATEGORIES): PiiSpan[] {
	const seen = new Set<string>();
	const spans: PiiSpan[] = [];

	for (const { category, value } of detectPiiMatches(content, categories)) {
		const key = `${category}:${value}`;

		if (seen.has(key)) continue;
		seen.add(key);
		spans.push({ category, value, maskedPreview: maskPiiValue(category, value) });
	}

	return spans;
}

export function sanitizeChatMessageContent(
	content: string,
	categories: readonly PiiCategory[] = DEFAULT_REDACTION_CATEGORIES,
) {
	const matches = detectPiiMatches(content, categories);
	const sanitizedContent = applyPiiMatches(content, matches);

	return {
		sanitizedContent,
		redactionsApplied: sanitizedContent !== content,
		spans: detectPiiSpans(content, categories),
	};
}

function detectPiiMatches(content: string, categories: readonly PiiCategory[]): PiiMatch[] {
	const categorySet = new Set(categories);
	const matches: PiiMatch[] = [];

	for (const category of PII_CATEGORIES) {
		if (!categorySet.has(category) || !CATEGORY_PATTERNS[category]) continue;

		for (const match of content.matchAll(globalPiiPattern(category))) {
			const value = match[0];

			if (category === "credit_card" && !isLikelyCreditCard(value)) continue;
			const start = match.index ?? 0;
			matches.push({ category, value, start, end: start + value.length });
		}
	}

	return matches;
}

function applyPiiMatches(content: string, matches: readonly PiiMatch[]) {
	const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
	const out: string[] = [];
	let cursor = 0;

	for (const match of sorted) {
		if (match.start < cursor || match.end <= match.start || match.end > content.length) continue;
		out.push(content.slice(cursor, match.start), REDACTION_LABELS[match.category]);
		cursor = match.end;
	}

	out.push(content.slice(cursor));

	return out.join("");
}

export function maskPiiValue(category: PiiCategory, value: string) {
	if (category === "email") {
		const at = value.indexOf("@");

		return at > 0 ? `${value.slice(0, 1)}***${value.slice(at)}` : maskTail(value, 0);
	}

	if (category === "api_key") return `${value.slice(0, 3)}***${value.slice(-2)}`;

	if (category === "url") {
		try {
			const url = new URL(value);

			return `${url.protocol}//${url.hostname}/***`;
		} catch {
			return maskAll(value);
		}
	}

	if (category === "person" || category === "address" || category === "date") return maskAll(value);

	return maskTail(value, 4);
}

export function normalizePiiValue(category: PiiCategory, value: string) {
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
		default:
			return value.trim();
	}
}

export async function hashPiiValue(category: PiiCategory, value: string) {
	const secret =
		process.env.CHAT_SHARE_HASH_SECRET ??
		process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK ??
		"yello-dev-chat-share-hash-secret";

	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);

	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(normalizePiiValue(category, value)),
	);

	return Buffer.from(signature).toString("hex");
}

function maskTail(value: string, visible: number) {
	return value.length <= visible ? "*".repeat(Math.max(value.length, 1)) : `***${value.slice(-visible)}`;
}

function maskAll(value: string) {
	return "*".repeat(Math.max(value.length, 1));
}

export function resolveCategoryModes(
	chatPolicy: ChatPolicy | null,
	connectionPolicy: ConnectionPolicy | null,
): Record<PiiCategory, PiiMode> {
	// SAFETY: Iterating every PII_CATEGORIES entry supplies each required key with a PiiMode.
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [
			category,
			chatPolicy?.pii?.[category] ??
				connectionPolicy?.rules?.communication?.pii?.modes?.[category] ??
				DEFAULT_PII_MODES[category],
		]),
	) as Record<PiiCategory, PiiMode>;
}
